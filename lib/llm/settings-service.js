const { PROVIDERS, getModel, getProvider } = require("./catalog");

function normalizeLlmSettings(settings) {
  const llm = settings?.llm || {};
  return {
    enabled: llm.enabled === true,
    activeProvider: typeof llm.activeProvider === "string" ? llm.activeProvider : "",
    activeModel: typeof llm.activeModel === "string" ? llm.activeModel : "",
    activeReasoningEffort: validReasoningEffort(llm.activeReasoningEffort) ? llm.activeReasoningEffort : "medium",
    maxRunCostUsd: validBudget(llm.maxRunCostUsd) ? String(llm.maxRunCostUsd) : "0.25",
    maxRunDurationSeconds: validRunDuration(llm.maxRunDurationSeconds) ? Number(llm.maxRunDurationSeconds) : 60
  };
}

function availability(settings, credential, encryptionAvailable) {
  const reasons = [];
  if (!settings.enabled) reasons.push(reason("LLM_DISABLED", "LLM-assisted entry is disabled. Enable it in Settings."));
  const provider = getProvider(settings.activeProvider);
  if (!settings.activeProvider) reasons.push(reason("PROVIDER_MISSING", "No provider selected. Choose a provider in Settings."));
  else if (!provider?.functional) reasons.push(reason("PROVIDER_MISSING", "The selected provider is not available yet."));
  if (!settings.activeModel) reasons.push(reason("MODEL_MISSING", "No model selected. Choose a provider and model in Settings."));
  else if (!getModel(settings.activeProvider, settings.activeModel)?.available) reasons.push(reason("MODEL_UNAVAILABLE", "The selected model is unavailable. Choose another model in Settings."));
  if (!encryptionAvailable) reasons.push(reason("CREDENTIAL_KEY_UNAVAILABLE", "LLM credential encryption is not configured by this server."));
  if (!credential) reasons.push(reason("API_KEY_MISSING", `No API key found for ${provider?.label || "the selected provider"}. Add one in Settings.`));
  else if (credential.validation_status !== "valid") reasons.push(reason("API_KEY_INVALID", "The saved API key needs validation. Replace or validate it in Settings."));
  return { available: reasons.length === 0, reasons };
}

function publicSettings(settings, credential, encryptionAvailable) {
  const llm = normalizeLlmSettings(settings);
  const credentials = credential && Object.prototype.hasOwnProperty.call(credential, "openrouter")
    ? credential
    : { [llm.activeProvider || "openrouter"]: credential };
  return {
    ...llm,
    providers: PROVIDERS.map((provider) => ({
      id: provider.id,
      label: provider.label,
      functional: provider.functional,
      configured: Boolean(credentials[provider.id]),
      keyHint: credentials[provider.id]?.key_hint || "",
      validationStatus: credentials[provider.id]?.validation_status || "missing",
      validatedAt: credentials[provider.id]?.validated_at || null,
      models: provider.models.map(({ id, label, available, reasoningEfforts = [] }) => ({ id, label, available, reasoningEfforts }))
    })),
    availability: availability(llm, credentials[llm.activeProvider] || null, encryptionAvailable)
  };
}

function validateSettings(input) {
  const settings = {
    enabled: input?.enabled === true,
    activeProvider: String(input?.activeProvider || ""),
    activeModel: String(input?.activeModel || ""),
    activeReasoningEffort: validReasoningEffort(input?.activeReasoningEffort) ? input.activeReasoningEffort : "medium",
    maxRunCostUsd: String(input?.maxRunCostUsd ?? "0.25").trim(),
    maxRunDurationSeconds: Number(input?.maxRunDurationSeconds ?? 60)
  };
  if (settings.activeProvider && !getProvider(settings.activeProvider)?.functional) throw invalid("Unknown or unavailable provider");
  if (settings.activeModel && !getModel(settings.activeProvider, settings.activeModel)) throw invalid("Model does not belong to the selected provider");
  if (!validBudget(settings.maxRunCostUsd)) throw invalid("Run cost budget must be a positive USD amount up to 100.00");
  if (!validRunDuration(settings.maxRunDurationSeconds)) throw invalid("Run duration must be a whole number of seconds from 5 to 120");
  return settings;
}

function validBudget(value) {
  const text = String(value ?? "").trim();
  return /^\d+(?:\.\d{1,2})?$/.test(text) && Number(text) > 0 && Number(text) <= 100;
}
function validRunDuration(value) { return Number.isInteger(Number(value)) && Number(value) >= 5 && Number(value) <= 120; }
function validReasoningEffort(value) { return ["auto", "none", "low", "medium", "high", "xhigh", "max"].includes(String(value)); }
function reason(code, message) { return { code, message }; }
function invalid(message) { const error = new Error(message); error.status = 400; return error; }

module.exports = { normalizeLlmSettings, availability, publicSettings, validateSettings, validReasoningEffort };
