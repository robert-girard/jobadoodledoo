// These codes belong to Jobadoodledoo. Provider implementations translate
// upstream errors here and may supply an app-authored, operation-specific message.
const ERROR_DEFINITIONS = Object.freeze({
  API_KEY_REQUIRED: { status: 400, message: "Enter an API key to save." },
  CREDENTIAL_KEY_UNAVAILABLE: { status: 503, message: "The server’s credential encryption is unavailable. Ask the server administrator to check its encryption key." },
  INVALID_API_KEY: { status: 422, message: "The provider rejected the API key. Enter an active key for this provider." },
  INSUFFICIENT_PERMISSIONS: { status: 422, message: "The provider denied access. Check the key’s permissions and account restrictions." },
  INSUFFICIENT_CREDIT: { status: 422, message: "The provider has no remaining credit for this key. Check the account balance and key limit." },
  QUOTA_EXCEEDED: { status: 422, message: "The provider reported a usage quota or spend limit. Check billing and limits in the provider dashboard." },
  RATE_LIMITED: { status: 429, message: "The provider temporarily limited requests. Wait briefly and try again." },
  MODEL_UNAVAILABLE: { status: 422, message: "The selected model is unavailable or the project does not have access. Check model access or choose another model." },
  FETCH_FAILED: { status: 502, message: "The provider could not retrieve the job posting. Try Paste posting text instead." },
  OUTPUT_INVALID: { status: 422, message: "The provider returned invalid job details. Try again." },
  PROVIDER_TIMEOUT: { status: 504, message: "The provider took too long to respond. Try again." },
  PROVIDER_UNAVAILABLE: { status: 503, message: "The provider could not complete the request. Try again shortly." }
});

class LlmProviderError extends Error {
  constructor(code, { message, status } = {}) {
    if (!Object.hasOwn(ERROR_DEFINITIONS, code)) throw new TypeError("Unknown app provider error code");
    const definition = ERROR_DEFINITIONS[code];
    super(message ?? definition.message);
    this.code = code;
    this.status = status ?? definition.status;
  }
}

async function requestCredentialCheck(url, { apiKey, fetchImpl, signal }) {
  const validationSignal = signal || AbortSignal.timeout(10_000);
  try {
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal: validationSignal });
    const body = await response.json().catch(() => null);
    validationSignal.throwIfAborted();
    return { ok: response.ok, status: response.status, body };
  } catch {
    if (signal?.aborted && signal.reason?.code) throw signal.reason;
    throw new LlmProviderError(validationSignal.aborted ? "PROVIDER_TIMEOUT" : "PROVIDER_UNAVAILABLE");
  }
}

module.exports = { LlmProviderError, requestCredentialCheck };
