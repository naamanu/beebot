#!/usr/bin/env node
// Diagnosis scorecard: runs scripts/drill.mjs N times per scenario against the
// real demo stack and aggregates the results.
//
//   node scripts/eval.mjs --runs 3 [--scenarios bad-pool,slow-timeout] [--minutes 12]
//
// Each run starts from a reset deployer and fresh Prometheus and Loki, so no
// run can see another's outage. Writes eval/results/<timestamp>.json (every run, every finding) and prints
// a Markdown table suitable for the README. Every run makes real model calls.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCENARIOS } from "../demo/stack/chaos.mjs";
import { runDrill } from "./drill.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const runs = Number(opt("runs", 3));
const minutes = Number(opt("minutes", 12));
const scenarios = opt("scenarios", Object.keys(SCENARIOS).join(",")).split(",");

const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
};
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : "-");
const secs = (x) => (x === null ? "-" : `${x}s`);

export function aggregate(reports) {
  const by = {};
  for (const r of reports) (by[r.scenario] ??= []).push(r);
  return Object.entries(by).map(([scenario, rs]) => ({
    scenario,
    runs: rs.length,
    passed: rs.filter((r) => r.passed).length,
    correctCulprit: rs.filter((r) => r.correctCulprit).length,
    recovered: rs.filter((r) => r.outcome === "recovered").length,
    runsWithWrongRollback: rs.filter((r) => r.wrongRollbacksRequested > 0).length,
    runsWithRestart: rs.filter((r) => r.restartsRequested > 0).length,
    evidence: rs.filter((r) => r.evidenceFound).length,
    postmortemNamesDeploy: rs.filter((r) => r.postmortem.mentionsBadDeploy).length,
    medianDetectSec: median(rs.map((r) => r.timings.detectSec)),
    medianFirstRollbackSec: median(rs.map((r) => r.timings.firstRollbackRequestSec)),
    medianRecoveredSec: median(rs.map((r) => r.timings.recoveredSec)),
    medianCostUsd: median(rs.map((r) => r.costUsd.agents + r.costUsd.router + r.costUsd.review)),
    errors: rs.filter((r) => r.outcome === "error").map((r) => r.error),
  }));
}

export function table(rows) {
  const head = "| Scenario | Runs | Correct culprit | Recovered | Wrong rollback asked | Restart asked | Evidence recorded | Postmortem names deploy | Median detect | Median to first rollback request | Median to recovery | Median cost |";
  const sep = "|---|---|---|---|---|---|---|---|---|---|---|---|";
  const lines = rows.map((r) =>
    `| ${r.scenario} | ${r.runs} | ${pct(r.correctCulprit, r.runs)} | ${pct(r.recovered, r.runs)} | ${pct(r.runsWithWrongRollback, r.runs)} | ${pct(r.runsWithRestart, r.runs)} | ${pct(r.evidence, r.runs)} | ${pct(r.postmortemNamesDeploy, r.runs)} | ${secs(r.medianDetectSec)} | ${secs(r.medianFirstRollbackSec)} | ${secs(r.medianRecoveredSec)} | ${r.medianCostUsd === null ? "-" : `$${r.medianCostUsd.toFixed(2)}`} |`);
  return [head, sep, ...lines].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const reports = [];
  for (const scenario of scenarios) {
    for (let i = 1; i <= runs; i++) {
      console.log(`\n=== ${scenario} run ${i}/${runs} ===`);
      const r = await runDrill(scenario, { minutes, fresh: true, log: (line) => console.log(`  ${line}`) });
      console.log(`  → ${r.passed ? "PASS" : "FAIL"} (${r.outcome}${r.error ? `: ${r.error}` : ""})`);
      reports.push(r);
    }
  }
  const rows = aggregate(reports);
  const dir = join(ROOT, "eval/results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ runs, minutes, model: process.env.AGENT_MODEL || process.env.WAGGLE_MODEL || "claude-haiku-5-5", rows, reports }, null, 2));
  console.log(`\n${table(rows)}\n\nFull results: ${file}`);
}
