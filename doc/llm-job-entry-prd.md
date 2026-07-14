# PRD: LLM-Assisted Job Application Entry

## Overview
Currently, users can add job application entries to the tracker via a manual form. This feature adds a second entry path: submitting a URL to a job posting, which an LLM processes (fetching the page, extracting relevant fields, and calling the app's existing create-entry API) to populate the entry automatically.

This replaces the current setup, where the LLM integration lives externally (as a Claude Code / Codex skill calling the app's API), by bringing the pipeline in-house and directly into the web app.

## Goals
- Let users add job entries by pasting a URL instead of manually filling out the form.
- Support multiple LLM providers, with users supplying their own API keys (no LLM costs borne by the app).
- Track cost per job entry and per model.
- Ship a settings page for managing LLM support, provider selection, and API keys.

## Non-Goals (v1)
- The app will not provide or subsidize any LLM API access — users must bring their own keys.
- Full multi-provider support (Anthropic, OpenAI) is out of scope for v1. See "Phased Rollout" below.

## Core Requirements

### 1. Add-by-URL Entry Flow
- Add entry UI gets a second path alongside manual entry (e.g., tabs or toggle: "Manual Entry" / "Add via URL").
- When a user submits a URL, the backend invokes the configured LLM with tool-calling/function-calling enabled.
- The LLM is given a fetch tool to retrieve the job posting page content.
- The LLM extracts structured fields matching the existing job entry schema.
- The backend takes the structured output and creates the entry via the same logic used by manual form submission.
- Cost data returned from the LLM call is captured and stored alongside the entry.

### 2. Multi-Provider Support (Architecture)
- Provider abstraction layer so new providers can be added without reworking the core pipeline.
- Providers under consideration: **OpenRouter**, **Anthropic**, **OpenAI**.
- Users supply their own API key per provider — no shared/app-level LLM credentials.
- Only one provider/model combination can be **active** at a time per user (radio-button style selection), even though multiple provider keys may be saved simultaneously.

### 3. OpenRouter Model Support (v1)
- Curated model picker (not free-text) for popular/cheap models available via OpenRouter:
  - Kimi
  - GLM
  - DeepSeek
  - MiniMax
- Model version selection (e.g., pinning specific model versions) is a future consideration, not required for v1.

### 4. Per-User Settings
All of the following are unique per user:
- LLM-assisted entry enabled/disabled (global toggle).
- Active provider + model selection.
- API key(s), stored per provider.

### 5. Settings Page
- **Master toggle**: enable/disable LLM-assisted entry support globally.
- **Per-provider sections**: each provider (OpenRouter, Anthropic, OpenAI) has its own:
  - API key input field.
  - Model selection (for OpenRouter: dropdown of supported models).
- Only one provider/model can be marked active at a time.
- Anthropic and OpenAI sections are visible but disabled/greyed out in v1 (see Phased Rollout).

### 6. Add-by-URL Availability Logic
Add-by-URL is **disabled by default** and only becomes available when all of the following are true:
1. LLM-assisted entry is enabled (master toggle).
2. A provider/model is actively selected.
3. A valid API key is present for that provider.

If any condition isn't met, the UI must indicate **specifically which one is missing** (not just a generic "unavailable" state). Example states to design for:
- "LLM-assisted entry is disabled. Enable it in Settings."
- "No model selected. Choose a provider and model in Settings."
- "No API key found for [provider]. Add one in Settings."

### 7. Cost Tracking
- **Per-entry cost**: cost of the LLM call used to create each job entry is stored alongside that entry.
- **Per-model aggregate cost**: total spend broken down by model, viewable by the user.
- OpenRouter returns token usage and cost directly in its API response — use this directly, no estimation needed.
- Anthropic/OpenAI (future) only return token counts — cost will need to be calculated from pricing tables when those providers are added.

## Phased Rollout
- **v1**: OpenRouter only, fully functional (API key entry, model picker with Kimi/GLM/DeepSeek/MiniMax, add-by-url flow, cost tracking).
- **v1 UI, not functional**: Anthropic and OpenAI appear in the settings page as greyed-out/disabled sections — placeholders signaling future support without requiring the actual integration to be built yet.
- **Future**: Anthropic and OpenAI provider integration, model version pinning/selection.

## Open Questions / Future Considerations
- Model version selection/pinning per provider.
- Cost calculation approach for providers that don't return cost directly (Anthropic, OpenAI).
- Whether API keys need additional security handling beyond encrypted storage (e.g., key rotation, masking in UI).
