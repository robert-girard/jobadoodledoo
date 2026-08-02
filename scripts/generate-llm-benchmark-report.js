#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const input = process.env.LLM_BENCHMARK_INPUT || "output/llm-benchmark.json";
const output = process.env.LLM_BENCHMARK_REPORT || "output/llm-benchmark-report.html";
const report = JSON.parse(fs.readFileSync(input, "utf8"));
const results = report.results || [];
const groups = groupByModelAndSource(results);
const rows = Object.entries(groups).map(([key, entries]) => summary(key, entries));
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, page(report, rows, results), { mode: 0o600 });
console.log(`Wrote ${output}`);

function groupByModelAndSource(results) {
  return results.reduce((groups, result) => {
    const key = `${result.model}\u0000${result.sourceMode || "fetched"}`;
    (groups[key] ||= []).push(result);
    return groups;
  }, {});
}

function summary(key, entries) {
  const [model, sourceMode] = key.split("\u0000");
  const timings = entries.map((entry) => entry.timings?.totalMs).filter(Number.isFinite);
  const costs = entries.map((entry) => Number(entry.usage?.cost)).filter(Number.isFinite);
  return {
    model, sourceMode, entries, cases: entries.length, success: entries.filter((entry) => entry.ok).length,
    schemaValid: entries.filter((entry) => entry.schemaValid).length,
    errors: entries.filter((entry) => !entry.ok).map((entry) => entry.errorCode || "QUALITY_GATE"),
    timing: distribution(timings), cost: distribution(costs), requests: entries.reduce((total, entry) => total + (entry.requestCount || 0), 0),
    repairs: entries.reduce((total, entry) => total + (entry.repairRequestCount || 0), 0)
  };
}

function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return { values: [], min: null, p50: null, p95: null, max: null };
  return { values: sorted, min: sorted[0], p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), max: sorted.at(-1) };
}

function percentile(values, quantile) {
  const position = (values.length - 1) * quantile;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return values[lower] + (values[upper] - values[lower]) * (position - lower);
}

function page(report, rows, results) {
  const body = rows.map((row) => `<tr><td>${escape(row.model)}</td><td>${modeLabel(row.sourceMode)}</td><td>${row.success}/${row.cases}</td><td>${row.schemaValid}/${row.cases}</td><td>${formatMs(row.timing.p50)}</td><td>${formatMs(row.timing.p95)}</td><td>${formatUsd(row.cost.p50)}</td><td>${formatUsd(row.cost.p95)}</td><td>${row.requests}</td><td>${row.repairs}</td><td>${escape(row.errors.join(", ") || "—")}</td></tr>`).join("");
  return `<!doctype html><meta charset="utf-8"><title>LLM benchmark</title><style>body{font:14px system-ui;margin:28px;color:#1c2430;max-width:1200px}table{border-collapse:collapse;width:100%;margin:18px 0}th,td{border:1px solid #ccd3dd;padding:8px;text-align:left}th{background:#edf2f7}.cards{display:flex;gap:12px;flex-wrap:wrap}.card{border:1px solid #ccd3dd;border-radius:8px;padding:12px;min-width:220px}.good{color:#086b3c}.bad{color:#a02f2f}svg{max-width:100%;border:1px solid #ccd3dd;background:#fff}small{color:#52606d}.matrix td:nth-child(3),.matrix td:nth-child(4){text-align:center}</style><h1>LLM extraction benchmark</h1><p>Generated ${escape(report.generatedAt || "unknown")}; prompt ${escape(report.promptVersion || "unknown")}. Redacted local artifact: no URLs, prompts, page content, or raw responses.</p><h2>Mode summary</h2><div class="cards">${summaryCards(rows)}</div><table><thead><tr><th>Model</th><th>Entry path</th><th>Release-gate success</th><th>Schema valid</th><th>Latency p50</th><th>Latency p95</th><th>Cost p50</th><th>Cost p95</th><th>Requests</th><th>Repairs</th><th>Failures</th></tr></thead><tbody>${body}</tbody></table><h2>Paired listing comparison</h2><p>Each line connects the same listing through URL retrieval and pasted-text entry.</p>${pairedDotPlot(results, "timings", "End-to-end time", "ms")}${pairedDotPlot(results, "cost", "Reported cost", "USD")}<h2>Case matrix</h2>${caseMatrix(results)}<small>Percentiles are descriptive only. Direct evaluation makes one provider request per case and does not exercise the in-app repair request.</small>`;
}

function summaryCards(rows) { return rows.map((row) => `<div class="card"><strong>${escape(row.model)}</strong><br>${modeLabel(row.sourceMode)}<br><span class="${row.success === row.cases ? "good" : "bad"}">${row.success}/${row.cases} pass</span><br>p50 ${formatMs(row.timing.p50)} · ${formatUsd(row.cost.p50)}</div>`).join(""); }
function pairedDotPlot(results, metric, title, unit) {
  const pairs = pairResults(results).filter((pair) => pair.fetched && pair.user_pasted);
  const values = pairs.flatMap((pair) => [metricValue(pair.fetched, metric), metricValue(pair.user_pasted, metric)]).filter(Number.isFinite);
  if (!values.length) return "<p>No paired data.</p>";
  const max = Math.max(...values) || 1; const height = pairs.length * 34 + 62;
  const marks = pairs.map((pair, index) => { const y = 42 + index * 34; const x = (value) => 210 + (value / max) * 620; return `<text x="8" y="${y + 4}">${escape(pair.label)}</text><line x1="${x(metricValue(pair.fetched, metric))}" x2="${x(metricValue(pair.user_pasted, metric))}" y1="${y}" y2="${y}" stroke="#718096"/><circle cx="${x(metricValue(pair.fetched, metric))}" cy="${y}" r="5" fill="#2b6cb0"/><circle cx="${x(metricValue(pair.user_pasted, metric))}" cy="${y}" r="5" fill="#d53f8c"/>`; }).join("");
  return `<h3>${escape(title)}</h3><p><span style="color:#2b6cb0">● URL retrieved</span> &nbsp; <span style="color:#d53f8c">● Pasted text</span></p><svg viewBox="0 0 900 ${height}" role="img" aria-label="Paired ${metric} comparison"><text x="210" y="18">0 ${escape(unit)}</text><text x="760" y="18">${formatValue(max, unit)}</text>${marks}</svg>`;
}
function pairResults(results) { const pairs = new Map(); for (const result of results) { const caseId = String(result.caseId || "").replace(/-(url|paste)$/i, ""); const key = `${result.model}\u0000${caseId}`; const pair = pairs.get(key) || { label: `${result.model}: ${caseId}` }; pair[result.sourceMode || "fetched"] = result; pairs.set(key, pair); } return [...pairs.values()]; }
function metricValue(result, metric) { return metric === "timings" ? result.timings?.totalMs : Number(result.usage?.cost); }
function caseMatrix(results) { const rows = results.map((item) => `<tr><td>${escape(item.model)}</td><td>${escape(item.caseId)}</td><td>${modeLabel(item.sourceMode || "fetched")}</td><td class="${item.ok ? "good" : "bad"}">${item.ok ? "Pass" : "Fail"}</td><td>${item.schemaValid ? "Yes" : "No"}</td><td>${item.requiredFieldCorrect ? "Yes" : "No"}</td><td>${item.sourceUrlRetained ? "Yes" : "No"}</td><td>${formatMs(item.timings?.totalMs)}</td><td>${formatUsd(item.usage?.cost)}</td><td>${escape(item.errorCode || "—")}</td></tr>`).join(""); return `<table class="matrix"><thead><tr><th>Model</th><th>Case</th><th>Entry path</th><th>Gate</th><th>Schema</th><th>Required facts</th><th>URL retained</th><th>Time</th><th>Cost</th><th>Error</th></tr></thead><tbody>${rows}</tbody></table>`; }
function modeLabel(value) { return value === "user_pasted" ? "Pasted text" : "URL retrieved"; }
function formatMs(value) { return value == null ? "—" : `${Math.round(value)} ms`; }
function formatUsd(value) { return value == null ? "—" : `$${Number(value).toFixed(6)}`; }
function formatValue(value, unit) { return unit === "ms" ? `${Math.round(value)} ms` : `$${Number(value).toFixed(4)}`; }
function escape(value) { return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }
