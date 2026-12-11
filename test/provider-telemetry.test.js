const test = require("node:test");
const assert = require("node:assert/strict");
const openai = require("../lib/llm/providers/openai");
const openrouter = require("../lib/llm/providers/openrouter");

const apiKey = "provider-secret-sentinel";
const prompt = { system: "system prompt", user: "extract facts" };
const schema = { name: "job", strict: true, schema: { type: "object", properties: {} } };
const limits = { jobLink: "https://jobs.example.test/role", timeoutMs: 1000 };

function recorder({ throwStart = false, throwSet = false } = {}) {
  const spans = [];
  const telemetry = {
    startSpan(name, options) {
      if (throwStart) throw new Error("telemetry unavailable");
      const span = {
        name,
        options,
        attributes: { ...options.attributes },
        ended: 0,
        setAttribute(key, value) { if (throwSet) throw new Error("set failed"); this.attributes[key] = value; },
        setAttributes(values) { if (throwSet) throw new Error("set failed"); Object.assign(this.attributes, values); },
        setStatus(status) { this.status = status; },
        end() { this.ended += 1; }
      };
      spans.push(span);
      return span;
    }
  };
  return { telemetry, spans };
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (name) => name.toLowerCase() === "x-request-id" ? "request-sentinel" : null }, json: async () => body };
}

function decoded(value) { return JSON.parse(value); }

test("OpenRouter disabled path preserves its request and emits no span", async () => {
  let request;
  const result = await openrouter.extractJob({
    apiKey, modelId: "provider/model", prompt, schema, limits,
    fetchImpl: async (_url, options) => { request = options; return response({ id: "completion", model: "provider/model", choices: [{ message: { content: '{"role":"Engineer"}' } }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, cost: "0.0002" } }); }
  });
  const body = JSON.parse(request.body);
  assert.equal(request.headers.Authorization, `Bearer ${apiKey}`);
  assert.deepEqual(body.messages, [
    { role: "system", content: prompt.system },
    { role: "user", content: openrouter.buildUserMessage(prompt.user, "", [], "fetched") }
  ]);
  assert.deepEqual(result.payload, { role: "Engineer" });
});

test("OpenRouter pasted generation omits payloads and preserves safe metadata, usage, cost, and credential isolation", async () => {
  const { telemetry, spans } = recorder();
  let request;
  await assert.rejects(openrouter.extractJob({
    apiKey, modelId: "provider/model", prompt, schema, limits, telemetry,
    sourceContent: "pasted source marker", sourceMode: "user_pasted", attempt: "repair",
    fetchImpl: async (_url, options) => {
      request = options;
      return response({
        id: "completion-secret", model: "provider/model", provider: "route-a",
        choices: [{ finish_reason: "tool_calls", message: {
          content: `not json ${apiKey}`, reasoning: "reasoning marker",
          tool_calls: [{ id: "call-1", type: "function", function: { name: "lookup", arguments: '{"q":"x"}' } }],
          annotations: [{ type: "url_citation", url: "https://jobs.example.test/role" }]
        } }],
        usage: {
          prompt_tokens: 20, prompt_tokens_details: { cached_tokens: 8, cache_write_tokens: 5 },
          completion_tokens: 12, completion_tokens_details: { reasoning_tokens: 4 }, total_tokens: 32,
          cost: "0.0003", server_tool_use: { web_search_requests: 2, web_fetch_requests: 1, [apiKey]: 1 }
        }
      });
    }
  }), (error) => error.code === "OUTPUT_INVALID");
  const span = spans[0];
  assert.equal(span.name, "llm.generation");
  assert.equal(span.options.parent, undefined);
  assert.equal(span.attributes["langfuse.observation.metadata.attempt"], "repair");
  assert.equal(span.attributes["langfuse.observation.metadata.api_type"], "chat_completions");
  assert.equal(span.attributes["gen_ai.provider.name"], "openrouter");
  assert.equal(span.ended, 1);
  assert.equal(span.attributes["langfuse.observation.input"], undefined);
  assert.equal(span.attributes["langfuse.observation.output"], undefined);
  assert.equal(span.attributes["langfuse.observation.metadata.routed_provider"], "route-a");
  assert.equal(span.attributes["langfuse.observation.metadata.tools"], undefined);
  assert.equal(span.attributes["langfuse.observation.metadata.annotations"], undefined);
  assert.equal(JSON.stringify(span.attributes).includes("pasted source marker"), false);
  assert.equal(JSON.stringify(span.attributes).includes("reasoning marker"), false);
  assert.equal(JSON.stringify(span.attributes).includes("url_citation"), false);
  assert.deepEqual(decoded(span.attributes["langfuse.observation.metadata.server_tool_use"]), { web_search_requests: 2, web_fetch_requests: 1 });
  const counts = decoded(span.attributes["langfuse.observation.usage_details"]);
  assert.deepEqual(counts, { input: 7, output: 8, total: 32, input_cached: 8, input_cache_write: 5, output_reasoning: 4 });
  assert.equal(span.attributes["langfuse.observation.cost_details"], '{"total":0.0003}');
  assert.equal(JSON.stringify(span.attributes).includes(apiKey), false);
  assert.equal(JSON.stringify(request).includes(apiKey), true); // credential is confined to the provider request.
});

test("OpenAI pasted generation omits output payloads and preserves Responses semantics, usage, cost, and credential isolation", async () => {
  const { telemetry, spans } = recorder();
  let request;
  await assert.rejects(openai.extractJob({
    apiKey, modelId: "gpt-6-luna", reasoningEffort: "high", prompt, schema, limits, telemetry,
    sourceContent: "pasted marker", sourceMode: "user_pasted",
    fetchImpl: async (_url, options) => {
      request = options;
      return response({
        id: "resp-1", model: "gpt-6-luna-2026-12-03",
        output: [
          { id: "msg-1", type: "message", role: "assistant", content: [{ type: "output_text", text: `invalid ${apiKey}`, annotations: [{ type: "url_citation", url: "https://jobs.example.test/role" }] }] },
          { id: "reason-1", type: "reasoning", summary: [{ type: "summary_text", text: "summary marker" }] },
          { id: "search-1", type: "web_search_call", status: "completed", action: { query: "role" } }
        ],
        usage: { input_tokens: 15, input_tokens_details: { cached_tokens: 5, cache_write_tokens: 3 }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 2 }, total_tokens: 22 }
      });
    }
  }), (error) => error.code === "OUTPUT_INVALID");
  const requestBody = JSON.parse(request.body);
  assert.equal(requestBody.model, "gpt-6-luna");
  assert.equal(requestBody.reasoning.effort, "high");
  assert.equal(requestBody.instructions, prompt.system);
  assert.match(requestBody.input, /pasted marker/);
  const span = spans[0];
  assert.equal(span.attributes["openai.api.type"], "responses");
  assert.equal(span.attributes["langfuse.observation.metadata.api_type"], "responses");
  assert.equal(span.attributes["gen_ai.provider.name"], "openai");
  assert.equal(span.attributes["gen_ai.operation.name"], "chat");
  assert.equal(span.attributes["gen_ai.response.model"], "gpt-6-luna-2026-12-03");
  assert.equal(span.attributes["langfuse.observation.output"], undefined);
  assert.equal(span.attributes["langfuse.observation.metadata.tools"], undefined);
  assert.equal(JSON.stringify(span.attributes).includes("pasted marker"), false);
  assert.equal(JSON.stringify(span.attributes).includes("summary marker"), false);
  assert.equal(JSON.stringify(span.attributes).includes("url_citation"), false);
  assert.equal(JSON.stringify(span.attributes).includes(apiKey), false);
  assert.deepEqual(decoded(span.attributes["langfuse.observation.usage_details"]), { input: 7, output: 5, total: 22, input_cached: 5, input_cache_write: 3, output_reasoning: 2 });
  assert.equal(span.attributes["langfuse.observation.metadata.cost_source"], "app_estimate");
  assert.match(span.attributes["langfuse.observation.metadata.cost_pricing_version"], /gpt-6-luna/);
});

test("telemetry construction and setter failures fail open without changing provider output", async () => {
  for (const config of [{ throwStart: true }, { throwSet: true }]) {
    const { telemetry, spans } = recorder(config);
    const result = await openrouter.extractJob({
      apiKey, modelId: "provider/model", prompt, schema, limits, telemetry,
      fetchImpl: async () => response({ id: "completion", choices: [{ message: { content: '{"role":"Engineer"}' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: "0.0001" } })
    });
    assert.deepEqual(result.payload, { role: "Engineer" });
    if (config.throwStart) assert.equal(spans.length, 0);
    else assert.equal(spans[0].ended, 1);
  }
});
