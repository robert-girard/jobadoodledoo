const { test, expect } = require("@playwright/test");

async function signIn(page) {
  await page.goto("/");
  await page.getByLabel("Password").fill("browser-test-password");
  const initialSettingsRendered = page.waitForResponse("**/api/llm/costs");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Applications" })).toBeVisible();
  await initialSettingsRendered;
}

async function openLoadedSettings(page) {
  // The app requests costs after it renders the reloaded settings.
  const settingsRendered = page.waitForResponse("**/api/llm/costs");
  await page.getByRole("button", { name: "Settings" }).click();
  await settingsRendered;
}

test("Settings exposes curated models and disabled URL entry explains setup", async ({ page }) => {
  await signIn(page);
  await openLoadedSettings(page);
  await expect(page.getByRole("heading", { name: "LLM-assisted entry" })).toBeVisible();
  await expect(page.getByLabel("Model")).toContainText("Kimi K2.5");
  await expect(page.getByLabel("Maximum accepted run cost (USD)")).toHaveValue("0.25");
  await expect(page.getByText("Anthropic — coming later")).toBeVisible();
  await expect(page.getByLabel("Active provider")).toContainText("OpenAI");
  await page.getByLabel("Active provider").selectOption("openai");
  await expect(page.getByLabel("Model")).toContainText("GPT-6 Luna");
  await expect(page.getByLabel("Model")).toContainText("GPT 5.6 Luna");
  await page.getByLabel("Active provider").selectOption("openrouter");

  await page.getByRole("button", { name: "Applications" }).click();
  await page.getByRole("button", { name: /Quick add/ }).click();
  await page.getByRole("tab", { name: "Manual entry" }).press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Add via URL" })).toBeFocused();
  await expect(page.locator("#llmAvailability")).toContainText("LLM-assisted entry is disabled. Enable it in Settings.");
  await expect(page.getByRole("button", { name: "Create from URL" })).toBeDisabled();
  await expect(page.getByText(/Cannot create from URL: LLM-assisted entry is disabled/)).toBeVisible();
});

test("credential validation errors appear beside the API key controls", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/llm/providers/openai/credential", (route) => route.fulfill({
    status: 422,
    json: { code: "INSUFFICIENT_PERMISSIONS", error: "OpenAI denied access. Check that the key can list models." }
  }));
  await openLoadedSettings(page);
  await page.getByLabel("Active provider").selectOption("openai");
  await page.getByLabel("New or replacement key").fill("example-key");
  await page.getByRole("button", { name: "Save and validate key" }).click();
  const card = page.locator(".settings-card").filter({ has: page.getByRole("heading", { name: "OpenAI API key" }) });
  await expect(card.getByRole("status")).toHaveText("OpenAI denied access. Check that the key can list models.");
  await expect(card.getByRole("status")).toHaveClass(/error/);
  await expect(card.getByRole("button", { name: "Save and validate key" })).toBeEnabled();
});

test("manual entry remains usable alongside the URL tab", async ({ page }, testInfo) => {
  const caseId = `${testInfo.repeatEachIndex}-${testInfo.retry}`;
  const role = `Platform Engineer ${caseId}`;
  await signIn(page);
  await page.getByRole("button", { name: /Quick add/ }).click();
  await page.getByLabel("Source").fill("LinkedIn");
  await page.getByLabel("Company", { exact: true }).fill("Example Co");
  await page.getByLabel("Role").fill(role);
  await page.getByLabel("Job link").fill(`https://jobs.example.test/platform-${caseId}`);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: `Example Co - ${role}`, exact: true })).toBeVisible();
});

test("settings and URL entry controls remain usable at a mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await openLoadedSettings(page);
  await expect(page.getByRole("button", { name: "Save settings" })).toBeVisible();
  await page.getByRole("button", { name: "Applications" }).click();
  await page.getByRole("button", { name: /Quick add/ }).click();
  await page.getByRole("tab", { name: "Add via URL" }).click();
  await expect(page.getByRole("button", { name: "Create from URL" })).toBeVisible();
  await page.getByRole("tab", { name: "Paste posting text" }).click();
  await expect(page.getByRole("button", { name: "Create from pasted text" })).toBeVisible();
});

test("pasted posting text submits an explicit user_pasted source mode", async ({ page }) => {
  const settings = { enabled: true, activeProvider: "openrouter", activeModel: "z-ai/glm-5.2", maxRunCostUsd: "0.25", maxRunDurationSeconds: 60, availability: { available: true, reasons: [] }, providers: [] };
  let submitted;
  await signIn(page);
  await page.route("**/api/llm/settings", (route) => route.fulfill({ json: settings }));
  await page.route("**/api/llm/costs", (route) => route.fulfill({ json: { groups: [] } }));
  await page.route("**/api/llm/job-entry-runs**", async (route) => {
    if (route.request().method() === "POST") {
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: { run: { id: "paste-run" } } });
    }
    return route.fulfill({ json: { run: { id: "paste-run", status: "failed", errorMessage: "Test complete", cost: { amount: "0", unit: "USD" } } } });
  });
  await openLoadedSettings(page);
  await page.getByRole("button", { name: "Applications" }).click();
  await page.getByRole("button", { name: /Quick add/ }).click();
  await page.getByRole("tab", { name: "Paste posting text" }).click();
  await page.getByLabel("Posting URL").fill("https://jobs.example.test/pasted");
  await page.getByLabel("Job posting text").fill("Pasted job role text");
  await page.getByRole("button", { name: "Create from pasted text" }).click();
  await expect(page.getByText("Test complete")).toBeFocused();
  expect(submitted.sourceMode).toBe("user_pasted");
  expect(submitted.sourceText).toBe("Pasted job role text");
});

test("Settings saves the per-user run cost and duration limits", async ({ page }) => {
  await signIn(page);
  let saved;
  await page.route("**/api/llm/settings", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { ...saved, providers: [], availability: { available: false, reasons: [] } } });
  });
  await openLoadedSettings(page);
  await expect(page.getByLabel("Maximum accepted run cost (USD)")).toHaveValue("0.25");
  await expect(page.getByLabel("Maximum run duration (seconds)")).toHaveValue("60");
  await page.getByLabel("Maximum accepted run cost (USD)").fill("0.17");
  await page.getByLabel("Maximum run duration (seconds)").fill("45");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect.poll(() => saved?.maxRunCostUsd).toBe("0.17");
  await expect.poll(() => saved?.maxRunDurationSeconds).toBe("45");
});

test("URL entry falls back when randomUUID is unavailable, polls once, and renders its cost", async ({ page }) => {
  const generated = {
    id: "generated-1", dateApplied: "2026-07-13", source: "Example Careers", jobLink: "https://jobs.example.test/platform",
    sourceUrls: ["https://jobs.example.test/platform"], company: "Example Co", companySite: "", role: "Platform Engineer", salary: "",
    workMode: "unknown", officeFrequency: "", jobDescription: "", resumeUsed: "", coverLetterSubmitted: false, coverLetterNotes: "", status: "applied", notes: "",
    jobDetails: { summary: ["Platform role context.", "Reliable delivery ownership."], responsibilities: [], requiredQualifications: [], preferredQualifications: [], educationExperience: [], benefits: [], compensation: [], workMode: [], hiringNotes: [], sourceNotes: ["Source: jobs.example.test"] },
    llmGeneration: { provider: "openai", model: "gpt-5.6-luna", cost: { amount: "0.00905", unit: "USD", isEstimated: true, pricingVersion: "gpt-5.6-standard-2026-07-09" } }
  };
  const settings = {
    enabled: true, activeProvider: "openrouter", activeModel: "z-ai/glm-5.2", maxRunCostUsd: "0.25", maxRunDurationSeconds: 60, availability: { available: true, reasons: [] },
    providers: [{ id: "openrouter", configured: true, keyHint: "cret", validationStatus: "valid", models: [{ id: "z-ai/glm-5.2", label: "GLM 5.2", available: true }] }]
  };
  let runPosts = 0;
  let submitted;
  await page.addInitScript(() => Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: undefined }));
  await signIn(page);
  await page.route("**/api/llm/settings", (route) => route.fulfill({ json: settings }));
  await page.route("**/api/llm/costs", (route) => route.fulfill({ json: { groups: [{ provider: "openai", model: "gpt-5.6-luna", status: "succeeded", runCount: 1, cost: { amount: "0.00905", unit: "USD", isEstimated: true, pricingVersion: "gpt-5.6-standard-2026-07-09" } }] } }));
  await page.route("**/api/applications", (route) => route.fulfill({ json: { applications: [generated] } }));
  await page.route("**/api/llm/job-entry-runs**", async (route) => {
    if (route.request().method() === "POST") {
      runPosts += 1;
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: { run: { id: "run-1" } } });
    }
    return route.fulfill({ json: { run: { id: "run-1", status: "succeeded", cost: { amount: "0.00905", unit: "USD", isEstimated: true, pricingVersion: "gpt-5.6-standard-2026-07-09" }, application: generated, warnings: [] } } });
  });

  await openLoadedSettings(page);
  await expect(page.locator("#llmCosts")).toContainText("~0.00905 USD estimated");
  await page.getByRole("button", { name: "Applications" }).click();
  await page.getByRole("button", { name: /Quick add/ }).click();
  await page.getByRole("tab", { name: "Add via URL" }).click();
  await page.getByLabel("Job URL").fill(generated.jobLink);
  await page.getByRole("button", { name: "Create from URL" }).click();

  await expect(page.getByText("Application created. Estimated cost: ~0.00905 USD.")).toBeFocused();
  await expect(page.getByText("Example Co - Platform Engineer")).toBeVisible();
  await expect(page.getByText("Generated with openai / gpt-5.6-luna — Estimated cost: ~0.00905 USD")).toBeVisible();
  await expect(page.getByLabel("Job URL")).toHaveValue("");
  expect(runPosts).toBe(1);
  expect(submitted.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("jobadoodledoo-llm-run"))).toBeNull();
});
