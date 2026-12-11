const crypto = require("node:crypto");
const { createLangfuseTelemetry } = require("./langfuse-exporter");

function createCliTelemetry(environment) {
  return createLangfuseTelemetry({ environment });
}
function startCliRun(telemetry, { sourceMode, provider, model, promptVersion, jobLink }) {
  const runId = crypto.randomUUID();
  let root;
  try {
    root = telemetry?.startSpan?.("llm.job_entry", { attributes: {
      "langfuse.observation.type": "chain",
      "langfuse.observation.input": JSON.stringify({ sourceMode, provider, model, promptVersion }),
      "langfuse.trace.name": "job-entry-cli",
      "langfuse.trace.metadata.runId": runId,
      "langfuse.trace.metadata.promptVersion": promptVersion,
      "langfuse.trace.metadata.sourceMode": sourceMode,
      "langfuse.trace.metadata.provider": provider,
      "langfuse.trace.metadata.model": model
    } });
  } catch { root = undefined; }
  return { runId, root };
}
function scopeCliTelemetry(telemetry, run) {
  if (!telemetry?.startSpan || telemetry.enabled === false) return undefined;
  return { startSpan(name, options = {}) {
    try { return telemetry.startSpan(name, { ...options, attributes: { ...(options.attributes || {}),
      "langfuse.trace.name": "job-entry-cli",
      "langfuse.trace.metadata.runId": run.runId,
      "langfuse.trace.metadata.promptVersion": run.promptVersion,
      "langfuse.trace.metadata.sourceMode": run.sourceMode,
      "langfuse.trace.metadata.provider": run.provider,
      "langfuse.trace.metadata.model": run.model } }); } catch { return undefined; }
  } };
}
function finishCliRun(span, outcome, failureStage = "") {
  if (!span) return;
  try { span.setAttribute?.("langfuse.observation.output", JSON.stringify({ status: outcome, ...(failureStage ? { failureStage } : {}) })); } catch {}
  try { span.setAttribute?.("langfuse.observation.metadata.outcome", outcome); } catch {}
  try { span.setAttribute?.("langfuse.observation.metadata.failure_stage", failureStage); } catch {}
  try { span.setStatus?.(outcome === "succeeded" ? { code: 1 } : { code: 2, message: "CLI extraction failed" }); } catch {}
  try { span.end?.(); } catch {}
}
module.exports = { createCliTelemetry, startCliRun, finishCliRun, scopeCliTelemetry };
