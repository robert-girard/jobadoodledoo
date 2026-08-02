#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { parseEvaluationCorpus } = require("../lib/llm/evaluation");
const { fetchPublicJobPage } = require("../lib/llm/safe-fetch");

const input = process.argv[2] || "data/llm-evaluation-corpus.json";
const output = process.argv[3] || "data/llm-evaluation-corpus.source-mode-pairs.json";
const candidatesFile = process.argv[4] || "";

async function main() {
  const source = parseEvaluationCorpus(JSON.parse(fs.readFileSync(input, "utf8")));
  const candidateCases = candidatesFile ? loadCandidates(candidatesFile) : [];
  const fetchedCases = [...source.cases, ...candidateCases];
  const ids = new Set();
  const cases = [];
  for (const item of fetchedCases) {
    if (item.sourceMode !== "fetched") throw new Error("Pair input must contain fetched cases only");
    if (ids.has(item.id)) throw new Error(`Duplicate case ID: ${item.id}`);
    ids.add(item.id);
    const page = await fetchPublicJobPage(item.jobLink);
    cases.push({ id: `${item.id}-url`.slice(0, 64), jobLink: item.jobLink, sourceMode: "fetched", expected: item.expected });
    cases.push({ id: `${item.id}-paste`.slice(0, 64), jobLink: item.jobLink, sourceMode: "user_pasted", sourceText: page.content, expected: item.expected });
  }
  const corpus = parseEvaluationCorpus({ version: 1, cases });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(corpus, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ input, candidatesFile: candidatesFile || null, output, cases: cases.length, fetchedCases: fetchedCases.length, status: "transport-pair-only-not-a-substitute-for-user-captured-paste-cases" }));
}

function loadCandidates(filename) {
  const value = JSON.parse(fs.readFileSync(filename, "utf8"));
  if (!Array.isArray(value.candidates)) throw new Error("Candidate file needs a candidates array");
  return value.candidates.map((item) => ({
    id: item.id,
    jobLink: item.jobLink,
    sourceMode: "fetched",
    expected: item.expected || {}
  }));
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
