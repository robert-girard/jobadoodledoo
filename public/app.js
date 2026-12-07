const state = {
  applications: [],
  editingId: null,
  expandedIds: new Set(),
  authConfig: null,
  userManager: null,
  oidcUser: null,
  me: null,
  llmSettings: null,
  activeRunId: null,
  llmCountdownTimer: null,
  llmCountdownDeadline: 0,
  llmCountdownMessage: null
};

const fields = [
  "applicationId",
  "dateApplied",
  "source",
  "jobLink",
  "company",
  "companySite",
  "role",
  "salary",
  "workMode",
  "officeFrequency",
  "jobDescription",
  "resumeUsed",
  "coverLetterSubmitted",
  "coverLetterNotes",
  "status",
  "notes"
];

const $ = (id) => document.getElementById(id);
const MASKED_CREDENTIAL = "••••••••••••••••";

async function api(path, options = {}) {
  const token = await accessToken();
  const response = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && state.authConfig?.enabled) {
    await clearOidcState();
    showLogin("Sign in again to continue.");
  }
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

async function boot() {
  const config = await api("/api/config", { skipAuth: true });
  state.authConfig = config.auth;
  const versionLabel = $("appVersion");
  versionLabel.hidden = !config.version;
  if (config.version) {
    const label = `Version ${config.version}`;
    versionLabel.textContent = config.build ? `${label} · Build ${config.build}` : label;
  }
  configureLoginView();

  if (state.authConfig.enabled) {
    await bootOidc();
    return;
  }

  const session = await api("/api/session", { skipAuth: true });
  if (!session.authConfigured) $("loginError").textContent = "Set APP_PASSWORD or OIDC configuration on the server.";
  if (session.authenticated) {
    await enterApp(await api("/api/me"));
  } else {
    showLogin();
  }
}

async function bootOidc() {
  state.userManager = new oidc.UserManager({
    authority: state.authConfig.authority,
    client_id: state.authConfig.clientId,
    redirect_uri: state.authConfig.redirectUri || window.location.origin + "/",
    post_logout_redirect_uri: state.authConfig.postLogoutRedirectUri || window.location.origin + "/",
    response_type: "code",
    scope: state.authConfig.scope || "openid profile email",
    automaticSilentRenew: true,
    loadUserInfo: true
  });

  state.userManager.events.addAccessTokenExpired(async () => {
    await clearOidcState();
    showLogin("Sign in again to continue.");
  });
  state.userManager.events.addSilentRenewError(async () => {
    await clearOidcState();
    showLogin("Sign in again to continue.");
  });

  if (window.location.search.includes("code=") || window.location.search.includes("error=")) {
    try {
      state.oidcUser = await state.userManager.signinRedirectCallback();
      window.history.replaceState({}, document.title, window.location.pathname);
    } catch (error) {
      showLogin(error.message);
      return;
    }
  } else {
    state.oidcUser = await state.userManager.getUser();
  }

  if (!state.oidcUser || state.oidcUser.expired) {
    showLogin();
    return;
  }

  await enterApp(await api("/api/me"));
}

async function accessToken() {
  if (!state.authConfig?.enabled || !state.userManager) return "";
  let user = state.oidcUser || (await state.userManager.getUser());
  if (!user) return "";
  if (user.expired) {
    try {
      user = await state.userManager.signinSilent();
    } catch {
      await clearOidcState();
      return "";
    }
  }
  state.oidcUser = user;
  return user.access_token || "";
}

async function clearOidcState() {
  if (state.userManager) await state.userManager.removeUser().catch(() => {});
  state.oidcUser = null;
  state.me = null;
}

function configureLoginView() {
  const oidcEnabled = Boolean(state.authConfig?.enabled);
  $("passwordField").hidden = oidcEnabled;
  $("password").required = !oidcEnabled;
  $("loginButton").textContent = oidcEnabled ? "Sign in with Keycloak" : "Sign in";
}

function showLogin(message = "") {
  $("loginView").hidden = false;
  $("appView").hidden = true;
  $("loginError").textContent = message;
}

async function enterApp(me) {
  state.me = me.user;
  $("loginView").hidden = true;
  $("appView").hidden = false;
  $("userIdentity").textContent =
    state.me?.name || state.me?.preferredUsername || state.me?.email ? `Signed in as ${state.me.name || state.me.preferredUsername || state.me.email}` : "";
  setDefaultDate();
  await Promise.all([loadApplications(), loadLlmSettings()]);
  const pendingRun = sessionStorage.getItem("jobadoodledoo-llm-run");
  if (pendingRun) {
    state.activeRunId = pendingRun;
    setQuickAddOpen(true);
    setEntryTab("url");
    pollLlmRun(pendingRun).catch((error) => { showLlmResult($("urlEntryMessage"), error.message); });
  }
}

function setDefaultDate() {
  const today = new Date().toISOString().slice(0, 10);
  $("dateApplied").value = today;
  $("llmDateApplied").value = today;
  $("pasteDateApplied").value = today;
}

async function loadLlmSettings() {
  state.llmSettings = await api("/api/llm/settings");
  renderLlmSettings();
  renderLlmAvailability();
  const costs = await api("/api/llm/costs");
  renderLlmCosts(costs.groups || []);
}

function renderLlmSettings(providerOverride = null, modelOverride = null) {
  const settings = state.llmSettings;
  if (!settings) return;
  $("llmEnabled").checked = settings.enabled;
  const providerSelect = $("llmProvider");
  providerSelect.innerHTML = `<option value="">Select provider</option>${(settings.providers || []).filter((provider) => provider.functional).map((provider) => `<option value="${escapeAttribute(provider.id)}">${escapeHtml(provider.label)}</option>`).join("")}`;
  const selectedProviderId = providerOverride ?? settings.activeProvider;
  $("llmProvider").value = selectedProviderId;
  $("llmReasoningEffort").value = settings.activeReasoningEffort || "medium";
  $("llmMaxRunCostUsd").value = settings.maxRunCostUsd;
  $("llmMaxRunDurationSeconds").value = settings.maxRunDurationSeconds;
  const activeProvider = settings.providers.find((provider) => provider.id === selectedProviderId) || settings.providers.find((provider) => provider.functional);
  const selectedModel = modelOverride ?? (selectedProviderId === settings.activeProvider ? settings.activeModel : "");
  $("llmModel").innerHTML = `<option value="">Select model</option>${(activeProvider?.models || []).map((model) => `<option value="${escapeAttribute(model.id)}" ${model.id === selectedModel ? "selected" : ""} ${model.available ? "" : "disabled"}>${escapeHtml(model.label)}</option>`).join("")}`;
  const activeModel = activeProvider?.models?.find((model) => model.id === selectedModel);
  const reasoningEfforts = activeModel?.reasoningEfforts || [];
  const reasoningLabel = $("llmReasoningEffort").closest("label");
  reasoningLabel.hidden = reasoningEfforts.length === 0;
  $("llmReasoningEffort").innerHTML = reasoningEfforts.map((effort) => `<option value="${effort}">${capitalize(effort)}</option>`).join("");
  if (reasoningEfforts.length) $("llmReasoningEffort").value = reasoningEfforts.includes(settings.activeReasoningEffort) ? settings.activeReasoningEffort : reasoningEfforts[0];
  renderLlmCredential(activeProvider);
}

function renderLlmCredential(activeProvider) {
  const providerLabel = activeProvider?.label || "Provider";
  $("llmCredentialTitle").textContent = `${providerLabel} API key`;
  $("openrouterCredentialStatus").textContent = activeProvider?.configured ? `Configured (ending ${activeProvider.keyHint || "unknown"}); ${activeProvider.validationStatus}.` : "No key configured.";
  const keyInput = $("openrouterKey");
  if (activeProvider?.configured && document.activeElement !== keyInput) {
    keyInput.value = MASKED_CREDENTIAL;
    keyInput.readOnly = true;
    keyInput.dataset.masked = "true";
  } else if (!activeProvider?.configured) {
    keyInput.value = "";
    keyInput.readOnly = false;
    delete keyInput.dataset.masked;
  }
}

function renderLlmAvailability() {
  const availability = state.llmSettings?.availability;
  if (!availability) return;
  const availabilityHtml = availability.available
    ? "Ready to extract a job posting. Provider costs vary by listing."
    : `${availability.reasons.map((reason) => `<p>${escapeHtml(reason.message)} <button type="button" class="inline-link" data-open-settings>Settings</button></p>`).join("")}`;
  [$("llmAvailability"), $("pasteLlmAvailability")].forEach((message) => {
    message.innerHTML = availabilityHtml;
    message.querySelectorAll("[data-open-settings]").forEach((button) => button.addEventListener("click", () => showView("settings")));
  });
  const unavailable = !availability.available;
  [
    { submit: $("urlSubmitButton"), message: $("urlEntryMessage"), action: "create from URL" },
    { submit: $("pasteSubmitButton"), message: $("pasteEntryMessage"), action: "create from pasted text" }
  ].forEach(({ submit, message, action }) => {
    submit.disabled = unavailable || Boolean(state.activeRunId);
    const failureMessage = unavailable ? `Cannot ${action}: ${availability.reasons.map((reason) => reason.message).join(" ")}` : "";
    submit.title = failureMessage;
    if (unavailable && !state.activeRunId) message.textContent = failureMessage;
    else if (message.textContent.startsWith("Cannot create from")) message.textContent = "";
  });
}

function renderLlmCosts(groups) {
  $("llmCosts").innerHTML = groups.length ? groups.map((group) => `<p><strong>${escapeHtml(group.model)}</strong> — ${escapeHtml(group.status)}: ${formatLlmCost(group.cost)} (${group.runCount} run${group.runCount === 1 ? "" : "s"})</p>`).join("") : "No recorded LLM costs.";
}

function formatLlmCost(cost, includeEstimateLabel = true) {
  const amount = `${cost?.isEstimated ? "~" : ""}${escapeHtml(cost?.amount || "0")} ${escapeHtml(cost?.unit || "USD")}`;
  return cost?.isEstimated && includeEstimateLabel ? `${amount} estimated` : amount;
}

function showView(view) {
  const settings = view === "settings";
  $("settingsView").hidden = !settings;
  $("applicationForm").hidden = settings;
  $("applicationForm").nextElementSibling.hidden = settings;
  $("applicationsViewButton").classList.toggle("active", !settings);
  $("settingsViewButton").classList.toggle("active", settings);
  $("applicationsViewButton").toggleAttribute("aria-current", !settings);
  $("settingsViewButton").toggleAttribute("aria-current", settings);
  if (settings) loadLlmSettings().catch((error) => { $("llmSettingsMessage").textContent = error.message; });
}

function setEntryTab(tab) {
  ["manual", "url", "paste"].forEach((name) => {
    const selected = name === tab;
    $(`${name}Panel`).hidden = !selected;
    $(`${name}Tab`).setAttribute("aria-selected", String(selected));
    $(`${name}Tab`).classList.toggle("secondary", !selected);
  });
  if (tab !== "manual") renderLlmAvailability();
}

function handleEntryTabKeydown(event) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const tabs = ["manual", "url", "paste"];
  const current = tabs.findIndex((tab) => $(`${tab}Tab`) === event.currentTarget);
  const tab = event.key === "Home" ? "manual" : event.key === "End" ? "paste" : tabs[(current + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length];
  setEntryTab(tab);
  $(`${tab}Tab`).focus();
}

function setQuickAddOpen(open) {
  $("applicationForm").classList.toggle("collapsed", !open);
  $("quickAddBody").hidden = !open;
  $("quickAddToggle").setAttribute("aria-expanded", String(open));
  $("quickAddHint").textContent = open ? "Close" : "Open";
}

function toggleQuickAdd() {
  setQuickAddOpen($("quickAddBody").hidden);
}

async function loadApplications() {
  const data = await api("/api/applications");
  state.applications = data.applications;
  render();
}

function applicationFromForm() {
  return {
    dateApplied: $("dateApplied").value,
    source: $("source").value.trim(),
    jobLink: $("jobLink").value.trim(),
    company: $("company").value.trim(),
    companySite: $("companySite").value.trim(),
    role: $("role").value.trim(),
    salary: $("salary").value.trim(),
    workMode: $("workMode").value,
    officeFrequency: $("officeFrequency").value.trim(),
    jobDescription: $("jobDescription").value.trim(),
    resumeUsed: $("resumeUsed").value.trim(),
    coverLetterSubmitted: $("coverLetterSubmitted").checked,
    coverLetterNotes: $("coverLetterNotes").value.trim(),
    status: $("status").value,
    notes: $("notes").value.trim()
  };
}

function fillForm(app) {
  state.editingId = app.id;
  $("formTitle").textContent = "Edit application";
  setQuickAddOpen(true);
  for (const field of fields) {
    if (field === "applicationId") {
      $(field).value = app.id;
    } else if (field === "coverLetterSubmitted") {
      $(field).checked = Boolean(app[field]);
    } else {
      $(field).value = app[field] || "";
    }
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetForm() {
  state.editingId = null;
  $("applicationForm").reset();
  $("applicationId").value = "";
  $("formTitle").textContent = "New application";
  $("formMessage").textContent = "";
  setDefaultDate();
}

function render() {
  renderStats();
  const list = $("applicationList");
  const apps = filteredApplications();
  list.innerHTML = apps.map(renderCard).join("");
  $("emptyState").classList.toggle("visible", apps.length === 0);

  list.querySelectorAll("[data-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      const app = state.applications.find((item) => item.id === button.dataset.edit);
      if (app) fillForm(app);
    });
  });
  list.querySelectorAll("[data-delete]").forEach((button) => {
    button.addEventListener("click", () => deleteApplication(button.dataset.delete));
  });
  list.querySelectorAll("[data-card]").forEach((card) => {
    card.addEventListener("click", (event) => {
      if (event.target.closest("a, button, details")) return;
      toggleCard(card.dataset.card);
    });
    card.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target.closest("a, button, details")) return;
      event.preventDefault();
      toggleCard(card.dataset.card);
    });
  });
}

function toggleCard(id) {
  if (state.expandedIds.has(id)) {
    state.expandedIds.delete(id);
  } else {
    state.expandedIds.add(id);
  }
  render();
}

function renderStats() {
  $("totalCount").textContent = state.applications.length;
  $("activeCount").textContent = state.applications.filter((app) => !["rejected", "withdrawn"].includes(app.status)).length;
  $("interviewCount").textContent = state.applications.filter((app) => app.status === "interviewing").length;
}

function filteredApplications() {
  const query = $("searchInput").value.trim().toLowerCase();
  const mode = $("modeFilter").value;
  const status = $("statusFilter").value;
  const [sortField, sortDirection] = $("sortSelect").value.split(":");

  return state.applications
    .filter((app) => {
      const haystack = [
        app.company,
        app.role,
        app.source,
        ...(Array.isArray(app.sourceUrls) ? app.sourceUrls : []),
        app.salary,
        app.officeFrequency,
        app.jobDescription,
        flattenJobDetails(app.jobDetails),
        app.resumeUsed,
        app.notes
      ]
        .join(" ")
        .toLowerCase();
      return (!query || haystack.includes(query)) && (!mode || app.workMode === mode) && (!status || app.status === status);
    })
    .sort((a, b) => {
      const left = String(a[sortField] || "");
      const right = String(b[sortField] || "");
      const result = left.localeCompare(right);
      return sortDirection === "desc" ? -result : result;
    });
}

function renderCard(app) {
  const mode = app.workMode === "onsite" ? "On-site" : capitalize(app.workMode);
  const office = app.officeFrequency ? `, ${escapeHtml(app.officeFrequency)}` : "";
  const expanded = state.expandedIds.has(app.id);
  const preview = cardPreviewText(app);
  return `
    <article class="application-card ${expanded ? "expanded" : ""}" data-card="${app.id}" tabindex="0" aria-expanded="${expanded}">
      <div class="card-main">
        <h3>${escapeHtml(app.company)} - ${escapeHtml(app.role)}</h3>
        <div class="meta">
          <span>${escapeHtml(app.dateApplied)}</span>
          <span>${escapeHtml(app.source)}</span>
          <span>${escapeHtml(mode)}${office}</span>
          ${app.salary ? `<span>${escapeHtml(app.salary)}</span>` : ""}
          ${app.jobLink ? `<a href="${escapeAttribute(app.jobLink)}" target="_blank" rel="noreferrer">Listing</a>` : ""}
          ${app.companySite ? `<a href="${escapeAttribute(app.companySite)}" target="_blank" rel="noreferrer">Company</a>` : ""}
        </div>
        <div class="badges">
          <span class="badge">${escapeHtml(capitalize(app.status))}</span>
          ${app.resumeUsed ? `<span class="badge">${escapeHtml(app.resumeUsed)}</span>` : ""}
          ${app.coverLetterSubmitted ? `<span class="badge">Cover letter</span>` : ""}
        </div>
        ${app.llmGeneration ? `<p class="generation-meta">Generated with ${escapeHtml(app.llmGeneration.provider)} / ${escapeHtml(app.llmGeneration.model)} — ${app.llmGeneration.cost?.isEstimated ? "Estimated cost: " : ""}${formatLlmCost(app.llmGeneration.cost, false)}</p>` : ""}
        ${preview ? `<p class="description">${escapeHtml(preview)}</p>` : ""}
        ${expanded ? renderExpandedDetails(app, mode) : ""}
      </div>
      <div class="card-actions">
        <span class="expand-hint">${expanded ? "Collapse" : "Expand"}</span>
        <button class="secondary" type="button" data-edit="${app.id}">Edit</button>
        <button class="secondary" type="button" data-delete="${app.id}">Delete</button>
      </div>
    </article>
  `;
}

function cardPreviewText(app) {
  const summary = app.jobDetails?.summary;
  if (Array.isArray(summary) && summary.length) return summary.join(" ");
  if (typeof summary === "string" && summary.trim()) return summary.trim();
  return app.jobDescription || "";
}

function renderExpandedDetails(app, mode) {
  const detailRows = [
    ["Date applied", app.dateApplied],
    ["Source", app.source],
    ["Company", app.company],
    ["Role", app.role],
    ["Salary", app.salary],
    ["Work mode", mode],
    ["Office frequency", app.officeFrequency],
    ["Resume used", app.resumeUsed],
    ["Cover letter submitted", app.coverLetterSubmitted ? "Yes" : "No"],
    ["Cover letter notes", app.coverLetterNotes],
    ["Status", capitalize(app.status)],
    ["Source URLs", Array.isArray(app.sourceUrls) ? app.sourceUrls.join("\n") : ""],
    ["Created", formatDateTime(app.createdAt)],
    ["Updated", formatDateTime(app.updatedAt)]
  ].filter(([, value]) => value);

  return `
    <div class="expanded-details">
      ${renderJobDescription(app)}
      ${renderNotes(app)}
      <details class="secondary-details">
        <summary>Application details</summary>
        <dl class="detail-grid">
          ${detailRows
            .map(
              ([label, value]) => `
                <div>
                  <dt>${escapeHtml(label)}</dt>
                  <dd>${escapeHtml(value)}</dd>
                </div>
              `
            )
            .join("")}
        </dl>
        <div class="detail-links">
          ${app.jobLink ? `<a href="${escapeAttribute(app.jobLink)}" target="_blank" rel="noreferrer">Open listing</a>` : ""}
          ${renderSourceUrlLinks(app)}
          ${app.companySite ? `<a href="${escapeAttribute(app.companySite)}" target="_blank" rel="noreferrer">Open company site</a>` : ""}
        </div>
      </details>
    </div>
  `;
}

function renderSourceUrlLinks(app) {
  if (!Array.isArray(app.sourceUrls)) return "";
  return app.sourceUrls
    .filter((url) => url && url !== app.jobLink)
    .map((url, index) => `<a href="${escapeAttribute(url)}" target="_blank" rel="noreferrer">Source ${index + 2}</a>`)
    .join("");
}

function renderJobDescription(app) {
  const details = app.jobDetails || {};
  const sections = [
    renderStructuredSection("Role context", details.summary, "paragraph"),
    renderStructuredSection("Responsibilities", details.responsibilities),
    renderStructuredSection("Required qualifications", details.requiredQualifications),
    renderStructuredSection("Preferred qualifications", details.preferredQualifications),
    renderStructuredSection("Education / experience", details.educationExperience),
    renderStructuredSection("Benefits / perks", details.benefits),
    renderStructuredSection("Compensation", details.compensation),
    renderStructuredSection("Work mode", details.workMode)
  ].filter(Boolean);

  if (!sections.length) return app.jobDescription ? renderLongText("Full job context", app.jobDescription) : "";
  return `
    <section class="detail-block structured-block">
      <h4>Job description</h4>
      ${sections.join("")}
    </section>
  `;
}

function renderNotes(app) {
  const details = app.jobDetails || {};
  const sections = [
    renderStructuredSection("Source notes", details.sourceNotes),
    renderStructuredSection("Hiring notes", details.hiringNotes)
  ].filter(Boolean);

  if (!sections.length) return app.notes ? renderLongText("Notes", app.notes) : "";
  return `
    <section class="detail-block structured-block">
      <h4>Notes</h4>
      ${sections.join("")}
    </section>
  `;
}

function renderStructuredSection(title, value, style = "list") {
  const items = normalizeDetailItems(value);
  if (!items.length) return "";
  if (style === "paragraph") {
    return `
      <section class="structured-section">
        <h5>${escapeHtml(title)}</h5>
        ${items.map((item) => `<p>${escapeHtml(item)}</p>`).join("")}
      </section>
    `;
  }
  return `
    <section class="structured-section">
      <h5>${escapeHtml(title)}</h5>
      <ul>
        ${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
      </ul>
    </section>
  `;
}

function normalizeDetailItems(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || "").trim()).filter(Boolean);
  const text = String(value || "").trim();
  return text ? [text] : [];
}

function renderLongText(title, value) {
  return `
    <section class="detail-block">
      <h4>${escapeHtml(title)}</h4>
      <p>${escapeHtml(value)}</p>
    </section>
  `;
}

async function deleteApplication(id) {
  if (!confirm("Delete this application?")) return;
  await api(`/api/applications/${id}`, { method: "DELETE" });
  if (state.editingId === id) resetForm();
  await loadApplications();
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function capitalize(value) {
  const text = String(value || "");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

function flattenJobDetails(value) {
  if (!value || typeof value !== "object") return "";
  return Object.values(value)
    .flatMap((item) => (Array.isArray(item) ? item : [item]))
    .join(" ");
}

function formatDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

async function saveLlmSettings() {
  $("llmSettingsMessage").textContent = "Saving settings...";
  try {
    state.llmSettings = await api("/api/llm/settings", { method: "PUT", body: JSON.stringify({ enabled: $("llmEnabled").checked, activeProvider: $("llmProvider").value, activeModel: $("llmModel").value, activeReasoningEffort: $("llmReasoningEffort").value, maxRunCostUsd: $("llmMaxRunCostUsd").value, maxRunDurationSeconds: $("llmMaxRunDurationSeconds").value }) });
    renderLlmSettings();
    renderLlmAvailability();
    $("llmSettingsMessage").textContent = "Settings saved.";
  } catch (error) { $("llmSettingsMessage").textContent = error.message; }
}

function setCredentialMessage(text, isError = false) {
  const message = $("llmCredentialMessage");
  message.classList.toggle("error", isError);
  message.textContent = text;
}

async function saveProviderKey() {
  const apiKey = $("openrouterKey").value.trim();
  if (!apiKey || $("openrouterKey").dataset.masked) {
    setCredentialMessage("Enter an API key to save.", true);
    return;
  }
  const provider = $("llmProvider").value || "openrouter";
  const stillSelected = () => provider === ($("llmProvider").value || "openrouter");
  $("saveOpenrouterKey").disabled = true;
  $("removeOpenrouterKey").disabled = true;
  setCredentialMessage("Validating key...");
  try {
    state.llmSettings = await api(`/api/llm/providers/${encodeURIComponent(provider)}/credential`, { method: "PUT", body: JSON.stringify({ apiKey }) });
    if (stillSelected()) {
      $("openrouterKey").value = "";
      renderLlmCredential(state.llmSettings.providers.find((item) => item.id === provider));
      setCredentialMessage("API key saved and validated.");
    }
    renderLlmAvailability();
  } catch (error) {
    if (stillSelected()) setCredentialMessage(error.message, true);
  } finally {
    $("saveOpenrouterKey").disabled = false;
    $("removeOpenrouterKey").disabled = false;
  }
}

async function removeProviderKey() {
  try {
    const provider = $("llmProvider").value || "openrouter";
    await api(`/api/llm/providers/${encodeURIComponent(provider)}/credential`, { method: "DELETE" });
    await loadLlmSettings();
    setCredentialMessage("API key removed.");
  } catch (error) { setCredentialMessage(error.message, true); }
}

async function submitUrlEntry() {
  if (!state.llmSettings?.availability?.available || state.activeRunId) return;
  const payload = { jobLink: $("llmJobLink").value.trim(), dateApplied: $("llmDateApplied").value, status: $("llmStatus").value };
  if (!payload.jobLink || !payload.dateApplied) {
    $("urlEntryMessage").textContent = "Job URL and date applied are required.";
    return;
  }
  try { payload.idempotencyKey = createIdempotencyKey(); }
  catch (error) { $("urlEntryMessage").textContent = error.message; return; }
  showLlmProgress($("urlEntryMessage"), "Queueing job entry...");
  startLlmCountdown($("urlEntryMessage"));
  try {
    const data = await api("/api/llm/job-entry-runs", { method: "POST", body: JSON.stringify(payload) });
    state.activeRunId = data.run.id;
    sessionStorage.setItem("jobadoodledoo-llm-run", data.run.id);
    renderLlmAvailability();
    await pollLlmRun(data.run.id, "url");
  } catch (error) { showLlmResult($("urlEntryMessage"), error.message); }
}

async function submitPasteEntry() {
  if (!state.llmSettings?.availability?.available || state.activeRunId) return;
  const payload = { sourceMode: "user_pasted", jobLink: $("pasteJobLink").value.trim(), sourceText: $("pasteSourceText").value, dateApplied: $("pasteDateApplied").value, status: $("pasteStatus").value };
  if (!payload.jobLink || !payload.dateApplied || !payload.sourceText.trim()) {
    $("pasteEntryMessage").textContent = "Public job URL, pasted job posting text, and date applied are required.";
    return;
  }
  try { payload.idempotencyKey = createIdempotencyKey(); }
  catch (error) { $("pasteEntryMessage").textContent = error.message; return; }
  showLlmProgress($("pasteEntryMessage"), "Queueing pasted job posting...");
  startLlmCountdown($("pasteEntryMessage"));
  try {
    const data = await api("/api/llm/job-entry-runs", { method: "POST", body: JSON.stringify(payload) });
    state.activeRunId = data.run.id;
    sessionStorage.setItem("jobadoodledoo-llm-run", data.run.id);
    renderLlmAvailability();
    await pollLlmRun(data.run.id, "paste");
  } catch (error) { showLlmResult($("pasteEntryMessage"), error.message); }
}

function createIdempotencyKey() {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  if (typeof globalThis.crypto?.getRandomValues !== "function") throw new Error("This browser cannot create a secure request ID. Use a current browser or a secure localhost context.");
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function showLlmProgress(message, text) {
  message.classList.add("is-processing");
  message.setAttribute("aria-busy", "true");
  message.dataset.progressText = text;
  message.innerHTML = `<span class="loading-spinner" aria-hidden="true"></span><span data-llm-progress-text>${escapeHtml(text)}</span>`;
  updateLlmCountdown(message);
}

function showLlmResult(message, text) {
  stopLlmCountdown();
  message.classList.remove("is-processing");
  message.removeAttribute("aria-busy");
  message.textContent = text;
}

function startLlmCountdown(message) {
  stopLlmCountdown();
  const duration = Number(state.llmSettings?.maxRunDurationSeconds || 60);
  state.llmCountdownMessage = message;
  state.llmCountdownDeadline = Date.now() + Math.max(1, duration) * 1000;
  updateLlmCountdown(message);
  state.llmCountdownTimer = setInterval(() => updateLlmCountdown(message), 250);
}

function updateLlmCountdown(message) {
  if (!message || state.llmCountdownMessage !== message) return;
  const remaining = Math.max(0, Math.ceil((state.llmCountdownDeadline - Date.now()) / 1000));
  const text = message.querySelector("[data-llm-progress-text]");
  if (text) text.textContent = `${message.dataset.progressText || "Processing..."} (${remaining}s remaining)`;
}

function stopLlmCountdown() {
  if (state.llmCountdownTimer) clearInterval(state.llmCountdownTimer);
  state.llmCountdownTimer = null;
  state.llmCountdownDeadline = 0;
  state.llmCountdownMessage = null;
}

async function pollLlmRun(id, entryType = "url") {
  const message = $(`${entryType}EntryMessage`);
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const { run } = await api(`/api/llm/job-entry-runs/${encodeURIComponent(id)}`);
    if (["succeeded", "duplicate", "failed", "interrupted"].includes(run.status)) {
      state.activeRunId = null;
      sessionStorage.removeItem("jobadoodledoo-llm-run");
      renderLlmAvailability();
      if (run.status === "succeeded" || run.status === "duplicate") {
        showLlmResult(message, run.status === "duplicate" ? "An existing application was opened." : `Application created. ${run.cost?.isEstimated ? "Estimated cost" : "Cost"}: ${run.cost?.isEstimated ? "~" : ""}${run.cost.amount} ${run.cost.unit}.`);
        if (entryType === "paste") { $("pasteJobLink").value = ""; $("pasteSourceText").value = ""; }
        else $("llmJobLink").value = "";
        await loadApplications();
        if (run.application?.id) { state.expandedIds.add(run.application.id); render(); }
        await loadLlmSettings();
      } else showLlmResult(message, run.errorMessage || "Job entry failed. Try again.");
      message.focus();
      return;
    }
    showLlmProgress(message, run.status === "running" ? "Extracting job details..." : "Waiting to extract job details...");
    await new Promise((resolve) => setTimeout(resolve, Math.min(500 + attempt * 150, 2500)));
  }
  showLlmResult(message, "Still processing. Keep this tab open or return later.");
}

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("loginError").textContent = "";
  if (state.authConfig?.enabled) {
    await state.userManager.signinRedirect();
    return;
  }
  try {
    await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("password").value }) });
    await enterApp(await api("/api/me"));
  } catch (error) {
    $("loginError").textContent = error.message;
  }
});

$("logoutButton").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" }).catch(() => {});
  state.applications = [];
  if (state.authConfig?.enabled && state.userManager) {
    await state.userManager.signoutRedirect().catch(async () => {
      await clearOidcState();
      showLogin();
    });
    return;
  }
  showLogin();
});

$("applicationForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("formMessage").textContent = "Saving...";
  const payload = applicationFromForm();
  try {
    if (state.editingId) {
      await api(`/api/applications/${state.editingId}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      await api("/api/applications", { method: "POST", body: JSON.stringify(payload) });
    }
    resetForm();
    await loadApplications();
    $("formMessage").textContent = "Saved.";
  } catch (error) {
    $("formMessage").textContent = error.message;
  }
});

$("resetButton").addEventListener("click", resetForm);
$("quickAddToggle").addEventListener("click", toggleQuickAdd);
["searchInput", "modeFilter", "statusFilter", "sortSelect"].forEach((id) => $(id).addEventListener("input", render));
$("applicationsViewButton").addEventListener("click", () => showView("applications"));
$("settingsViewButton").addEventListener("click", () => showView("settings"));
$("manualTab").addEventListener("click", () => setEntryTab("manual"));
$("urlTab").addEventListener("click", () => setEntryTab("url"));
$("pasteTab").addEventListener("click", () => setEntryTab("paste"));
$("manualTab").addEventListener("keydown", handleEntryTabKeydown);
$("urlTab").addEventListener("keydown", handleEntryTabKeydown);
$("pasteTab").addEventListener("keydown", handleEntryTabKeydown);
$("saveLlmSettings").addEventListener("click", saveLlmSettings);
$("llmProvider").addEventListener("change", (event) => {
  setCredentialMessage("");
  renderLlmSettings(event.currentTarget.value);
});
$("llmModel").addEventListener("change", (event) => renderLlmSettings($("llmProvider").value, event.currentTarget.value));
$("saveOpenrouterKey").addEventListener("click", saveProviderKey);
$("removeOpenrouterKey").addEventListener("click", removeProviderKey);
$("openrouterKey").addEventListener("focus", (event) => {
  const input = event.currentTarget;
  if (input.dataset.masked) {
    input.value = "";
    input.readOnly = false;
    delete input.dataset.masked;
  }
});
$("openrouterKey").addEventListener("blur", (event) => {
  const input = event.currentTarget;
  const activeProvider = state.llmSettings?.providers?.find((provider) => provider.id === $("llmProvider").value);
  if (!input.value && activeProvider?.configured) {
    input.value = MASKED_CREDENTIAL;
    input.readOnly = true;
    input.dataset.masked = "true";
  }
});
["copy", "cut", "dragstart", "contextmenu"].forEach((eventName) => {
  $("openrouterKey").addEventListener(eventName, (event) => {
    if (event.currentTarget.dataset.masked) event.preventDefault();
  });
});
$("urlSubmitButton").addEventListener("click", submitUrlEntry);
$("pasteSubmitButton").addEventListener("click", submitPasteEntry);

boot().catch((error) => {
  $("loginView").hidden = false;
  $("loginError").textContent = error.message;
});
