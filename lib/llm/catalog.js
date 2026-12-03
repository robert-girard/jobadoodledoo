const OPENROUTER_MODELS = Object.freeze([
  { id: "moonshotai/kimi-k2.5", label: "Kimi K2.5", family: "Kimi", available: false, reasoningEfforts: [] },
  { id: "moonshotai/kimi-k3", label: "Kimi K3", family: "Kimi", available: true, reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "z-ai/glm-5.2", label: "GLM 5.2", family: "GLM", available: false, reasoningEfforts: ["high", "xhigh"] },
  { id: "deepseek/deepseek-v4-flash", label: "DeepSeek V4 Flash", family: "DeepSeek", available: true, reasoningEfforts: ["auto", "high", "xhigh"] },
  { id: "minimax/minimax-m2.7", label: "MiniMax M2.7", family: "MiniMax", available: false, reasoningEfforts: [] }
]);

const PROVIDERS = Object.freeze([
  { id: "openrouter", label: "OpenRouter", functional: true, models: OPENROUTER_MODELS },
  { id: "anthropic", label: "Anthropic", functional: false, models: [] },
  { id: "openai", label: "OpenAI", functional: true, models: [
    { id: "gpt-6-luna", label: "GPT-6 Luna", family: "GPT-6", available: true, reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-5.6-luna", label: "GPT 5.6 Luna", family: "GPT 5.6", available: true, reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-5.6-terra", label: "GPT 5.6 Terra", family: "GPT 5.6", available: true, reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"] }
  ] }
]);

function getProvider(id) {
  return PROVIDERS.find((provider) => provider.id === id) || null;
}

function getModel(providerId, modelId) {
  return getProvider(providerId)?.models.find((model) => model.id === modelId) || null;
}

module.exports = { OPENROUTER_MODELS, PROVIDERS, getProvider, getModel };
