#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const input = process.env.LLM_BENCHMARK_INPUT || "output/llm-benchmark.json";
const output = process.env.LLM_BENCHMARK_REPORT || "output/llm-benchmark-report.html";
const report = JSON.parse(fs.readFileSync(input, "utf8"));
const groups = groupByModel(report.results || []);
const rows = Object.entries(groups).map(([model, entries]) => summary(model, entries));
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, page(report, rows), { mode: 0o600 });
console.log(`Wrote ${output}`);

function groupByModel(results) {
  return results.reduce((groups, result) => {
    (groups[result.model] ||= []).push(result);
    return groups;
  }, {});
}

function summary(model, entries) {
  const timings = entries.map((entry) => entry.timings?.totalMs).filter(Number.isFinite);
  const costs = entries.map((entry) => Number(entry.usage?.cost)).filter(Number.isFinite);
  return {
    model, entries, cases: entries.length, success: entries.filter((entry) => entry.ok).length,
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

function page(report, rows) {
  const body = rows.map((row) => `<tr><td>${escape(row.model)}</td><td>${row.success}/${row.cases}</td><td>${row.schemaValid}/${row.cases}</td><td>${formatMs(row.timing.p50)}</td><td>${formatMs(row.timing.p95)}</td><td>${formatUsd(row.cost.p50)}</td><td>${formatUsd(row.cost.p95)}</td><td>${row.requests}</td><td>${row.repairs}</td><td>${escape(row.errors.join(", ") || "—")}</td></tr>`).join("");
  return `<!doctype html><meta charset="utf-8"><title>LLM benchmark</title><style>body{font:14px system-ui;margin:28px;color:#1c2430}table{border-collapse:collapse;width:100%;margin:18px 0}th,td{border:1px solid #ccd3dd;padding:8px;text-align:left}th{background:#edf2f7}svg{max-width:100%;border:1px solid #ccd3dd}small{color:#52606d}</style><h1>LLM extraction benchmark</h1><p>Generated ${escape(report.generatedAt || "unknown")}; prompt ${escape(report.promptVersion || "unknown")}. Redacted local artifact: no URLs, prompts, page content, or raw responses.</p><table><thead><tr><th>Model</th><th>Release-gate success</th><th>Schema valid</th><th>Latency p50</th><th>Latency p95</th><th>Cost p50</th><th>Cost p95</th><th>Requests</th><th>Repairs</th><th>Failures</th></tr></thead><tbody>${body}</tbody></table><h2>End-to-end latency distribution</h2>${boxPlot(rows, "timing", "ms")}<h2>Reported cost distribution</h2>${boxPlot(rows, "cost", "USD")}<small>With three cases per model, percentile and box-plot values are directional only. The evaluator makes one provider request per case; repair is not exercised by this direct benchmark.</small>`;
}

function boxPlot(rows, key, unit) {
  const values = rows.flatMap((row) => row[key].values);
  if (!values.length) return "<p>No data.</p>";
  const max = Math.max(...values) || 1;
  const height = rows.length * 58 + 40;
  const marks = rows.map((row, index) => {
    const [min, q1, median, q3, high] = fiveNumber(row[key].values);
    const y = 35 + index * 58;
    const x = (value) => 170 + (value / max) * 620;
    return `<text x="8" y="${y + 5}">${escape(row.model)}</text><line x1="${x(min)}" x2="${x(high)}" y1="${y}" y2="${y}" stroke="#40566e"/><rect x="${x(q1)}" y="${y - 12}" width="${Math.max(2, x(q3) - x(q1))}" height="24" fill="#90cdf4" stroke="#2b6cb0"/><line x1="${x(median)}" x2="${x(median)}" y1="${y - 14}" y2="${y + 14}" stroke="#1a365d" stroke-width="2"/><text x="805" y="${y + 5}">${formatValue(high, unit)}</text>`;
  }).join("");
  return `<svg viewBox="0 0 900 ${height}" role="img" aria-label="${key} box plot"><text x="170" y="18">0 ${escape(unit)}</text><text x="760" y="18">${formatValue(max, unit)}</text>${marks}</svg>`;
}

function fiveNumber(values) {
  if (!values.length) return [0, 0, 0, 0, 0];
  return [values[0], percentile(values, 0.25), percentile(values, 0.5), percentile(values, 0.75), values.at(-1)];
}
function formatMs(value) { return value == null ? "—" : `${Math.round(value)} ms`; }
function formatUsd(value) { return value == null ? "—" : `$${Number(value).toFixed(6)}`; }
function formatValue(value, unit) { return unit === "ms" ? `${Math.round(value)} ms` : `$${Number(value).toFixed(4)}`; }
function escape(value) { return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }
