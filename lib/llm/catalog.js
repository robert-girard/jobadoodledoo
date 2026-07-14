const OPENROUTER_MODELS = Object.freeze([
  { id: "moonshotai/kimi-k2.5", label: "Kimi K2.5", family: "Kimi", available: false },
  { id: "z-ai/glm-5.2", label: "GLM 5.2", family: "GLM", available: false },
  { id: "deepseek/deepseek-v4-flash", label: "DeepSeek V4 Flash", family: "DeepSeek", available: true },
  { id: "minimax/minimax-m2.7", label: "MiniMax M2.7", family: "MiniMax", available: false }
]);

const PROVIDERS = Object.freeze([
  { id: "openrouter", label: "OpenRouter", functional: true, models: OPENROUTER_MODELS },
  { id: "anthropic", label: "Anthropic", functional: false, models: [] },
  { id: "openai", label: "OpenAI", functional: false, models: [] }
]);

function getProvider(id) {
  return PROVIDERS.find((provider) => provider.id === id) || null;
}

function getModel(providerId, modelId) {
  return getProvider(providerId)?.models.find((model) => model.id === modelId) || null;
}

module.exports = { OPENROUTER_MODELS, PROVIDERS, getProvider, getModel };
