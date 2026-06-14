#!/usr/bin/env node
const fs = require("fs");

const inputPath = process.argv[2];
const apiBase = (process.env.JOBADOODLEDOO_API_BASE || "http://127.0.0.1:3000").replace(/\/+$/, "");
const token = process.env.AGENT_TOKEN;

if (!inputPath) {
  console.error("Usage: node .codex/skills/add-job-application-api/scripts/post-job.js <payload.json>");
  process.exit(1);
}

if (!token) {
  console.error("AGENT_TOKEN is required to use the Jobadoodledoo agent API.");
  process.exit(1);
}

async function main() {
  const payload = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const response = await fetch(`${apiBase}/api/agent/applications`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `API request failed with HTTP ${response.status}`);
  }
  const app = body.application || {};
  const action = body.created === false ? "Updated" : "Added";
  console.log(`${action} ${app.company || "application"} - ${app.role || ""}`.trim());
  console.log(`${body.created === false ? "updated" : "created"} via ${apiBase}/api/agent/applications`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
