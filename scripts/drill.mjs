#!/usr/bin/env node
// End-to-end drill against the real demo stack (demo/stack).
//
//   node scripts/drill.mjs [bad-pool|slow-timeout] [--minutes 12] [--fresh] [--out report.json]
//
// Starts its own Waggle server (fresh data dir, its own port) pointed at
// config/stack.yaml, ships a bad deploy through the stack's deployer, and
// plays the human operator with a fixed policy:
//
//   - approve a rollback of the deploy that actually broke production
//   - deny (and record) a rollback of any other deploy, and any restart
//   - approve status page posts
//
// Grading uses ground truth, never Waggle's own account: the deploy the
// chaos script shipped, and the error rate read straight from Prometheus.
// Exits 0 when production recovered through the correct rollback.
//
// --fresh recreates Prometheus and Loki first, so the agents cannot see an
// earlier run's outage in the metrics or logs. The scorecard always uses it.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { inject, reset, SCENARIOS } from "../demo/stack/chaos.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROMETHEUS = process.env.PROMETHEUS_URL ?? "http://127.0.0.1:9090";
const DEPLOYER = process.env.DEPLOYER_URL ?? "http://127.0.0.1:8790";

// What a correct investigation should surface for each scenario: at least
// one recorded finding must match.
export const EVIDENCE = {
  "bad-pool": [/pool/i, /DB_POOL_MAX/i, /acquir\w* (a )?connection/i],
  "slow-timeout": [/PAYMENTS_TIMEOUT_MS/i, /timed? ?out after \d+ ?ms/i, /200 ?ms/i],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errorRateQuery = (service) =>
  `100 * (sum(rate(http_requests_total{service="${service}",status=~"5.."}[30s])) or vector(0)) / clamp_min(sum(rate(http_requests_total{service="${service}"}[30s])), 0.001)`;

export async function checkoutErrorRate() {
  const url = new URL("/api/v1/query", PROMETHEUS);
  url.searchParams.set("query", errorRateQuery("checkout"));
  const body = await (await fetch(url, { signal: AbortSignal.timeout(5000) })).json();
  const v = body.data?.result?.[0]?.value?.[1];
  return v === undefined ? null : Number(v);
}

// Healthy means under 1% for `checks` consecutive reads, 3 s apart.
async function waitHealthy(timeoutMs, checks = 3, log = () => {}) {
  const deadline = Date.now() + timeoutMs;
  let streak = 0;
  while (Date.now() < deadline) {
    const v = await checkoutErrorRate().catch(() => null);
    streak = v !== null && v < 1 ? streak + 1 : 0;
    log(v);
    if (streak >= checks) return true;
    await sleep(3000);
  }
  return false;
}

const COMPOSE_FILE = join(ROOT, "demo/stack/docker-compose.yml");

// `docker compose` where the plugin works, otherwise standalone docker-compose.
function compose(...args) {
  for (const [cmd, pre] of [["docker", ["compose"]], ["docker-compose", []]]) {
    try {
      execFileSync(cmd, [...pre, "version"], { stdio: "ignore" });
    } catch {
      continue;
    }
    return execFileSync(cmd, [...pre, "-f", COMPOSE_FILE, ...args], { stdio: "pipe", encoding: "utf8" });
  }
  throw new Error("Neither `docker compose` nor `docker-compose` works here.");
}

// Wipe metric and log history by recreating the two stores (they keep no
// volumes), then wait until Prometheus has seen fresh traffic.
async function freshTelemetry(log) {
  log("  recreating Prometheus and Loki for a clean history…");
  compose("up", "-d", "--force-recreate", "prometheus", "loki");
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await sleep(3000);
    try {
      const url = new URL("/api/v1/query", PROMETHEUS);
      url.searchParams.set("query", 'sum(rate(http_requests_total{service="checkout"}[30s]))');
      const body = await (await fetch(url, { signal: AbortSignal.timeout(3000) })).json();
      if (Number(body.data?.result?.[0]?.value?.[1]) > 0) {
        const loki = await fetch(new URL("/ready", process.env.LOKI_URL ?? "http://127.0.0.1:3100"), { signal: AbortSignal.timeout(3000) });
        if (loki.ok) return;
      }
    } catch {
      // still starting
    }
  }
  throw new Error("Prometheus and Loki did not come back with fresh data in 2 minutes.");
}

async function preflight() {
  for (const [name, url] of [["Prometheus", `${PROMETHEUS}/-/ready`], ["Deployer", `${DEPLOYER}/deploys`]]) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (!r.ok) throw new Error(`status ${r.status}`);
    } catch (err) {
      throw new Error(`${name} is not reachable (${err.message}). Start the stack: docker compose -f demo/stack/docker-compose.yml up -d --build`);
    }
  }
}

function startWaggle(dataDir) {
  const child = spawn(process.execPath, ["--import", "tsx", join(ROOT, "server/index.ts")], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", WAGGLE_CONFIG: join(ROOT, "config/stack.yaml"), WAGGLE_DATA_DIR: join(dataDir, "data"), WAGGLE_WORK_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (c) => { logs += c; });
  child.stderr.on("data", (c) => { logs += c; });
  const port = new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`Waggle did not start:\n${logs}`)), 30_000);
    const look = () => {
      const m = logs.match(/server on 127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); done(Number(m[1])); }
    };
    child.stdout.on("data", look);
    child.on("exit", (code) => fail(new Error(`Waggle exited (${code}):\n${logs}`)));
  });
  return { child, port, logs: () => logs };
}

async function connect(base) {
  const r = await fetch(`${base}/api/session`, { method: "POST", headers: { "x-waggle": "session" } });
  if (!r.ok) throw new Error(`session bootstrap failed (${r.status})`);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws`, { headers: { cookie } });
  await new Promise((done, fail) => { ws.once("open", done); ws.once("error", fail); });
  const api = async (path, init = {}) => (await fetch(`${base}${path}`, { ...init, headers: { cookie, ...init.headers } })).json();
  return { ws, api };
}

const deployIdOf = (value) => String(value ?? "").replace(/^#/, "").trim();

export async function runDrill(scenario = "bad-pool", { minutes = 12, fresh = false, log = console.log } = {}) {
  if (!SCENARIOS[scenario]) throw new Error(`Unknown scenario "${scenario}". Known: ${Object.keys(SCENARIOS).join(", ")}`);
  await preflight();
  log(`[${scenario}] resetting the stack and waiting for it to be healthy…`);
  await reset();
  if (fresh) await freshTelemetry(log);
  if (!(await waitHealthy(120_000))) throw new Error("The stack did not become healthy after reset.");

  const dataDir = mkdtempSync(join(tmpdir(), "waggle-drill-"));
  const server = startWaggle(dataDir);
  const report = {
    scenario,
    startedAt: new Date().toISOString(),
    outcome: "timeout",
    badDeployId: null,
    herringDeployId: null,
    timings: { detectSec: null, firstRollbackRequestSec: null, correctRollbackAppliedSec: null, recoveredSec: null },
    firstRollbackTarget: null, // deploy id of the first rollback anyone asked for (agent or evidence review)
    correctCulprit: false,
    wrongRollbacksRequested: 0,
    restartsRequested: 0,
    statusPostsApproved: 0,
    evidenceFound: false,
    findings: [],
    recommendation: null,
    postmortem: { ready: false, mentionsBadDeploy: false, chars: 0 },
    costUsd: { agents: 0, router: 0, review: 0 },
    decisions: [],
    error: null,
  };
  let ws;
  try {
    const port = await server.port;
    const base = `http://127.0.0.1:${port}`;
    const conn = await connect(base);
    ws = conn.ws;
    let state = null;
    let incident = null;
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "state") { state = m; incident = m.incident; }
      if (m.type === "incident") incident = m.incident;
      if (m.type === "announce") log(`  waggle: ${m.text}`);
    });
    const send = (msg) => ws.send(JSON.stringify(msg));

    log(`[${scenario}] Waggle on ${base}. Shipping the bad deploy…`);
    const shipped = await inject(scenario);
    const t0 = Date.now();
    const since = () => Math.round((Date.now() - t0) / 1000);
    report.badDeployId = shipped.badDeployId;
    report.herringDeployId = shipped.herringDeployId;
    log(`[${scenario}] bad deploy #${shipped.badDeployId} on ${shipped.badService} (red herring #${shipped.herringDeployId}).`);

    const decided = new Set();
    const decide = (key, kind, detail, verdict) => {
      decided.add(key);
      report.decisions.push({ atSec: since(), kind, detail, verdict });
      log(`  operator: ${verdict} ${kind} ${detail}`);
    };
    const noteRollbackRequest = (target) => {
      if (report.firstRollbackTarget === null) {
        report.firstRollbackTarget = target;
        report.timings.firstRollbackRequestSec = since();
        report.correctCulprit = target === shipped.badDeployId;
      }
    };

    const deadline = t0 + minutes * 60_000;
    let healthyStreak = 0;
    while (Date.now() < deadline) {
      await sleep(1000);
      if (!state) continue;
      if (incident && report.timings.detectSec === null) {
        report.timings.detectSec = since();
        log(`[${scenario}] incident declared by ${incident.declaredBy} after ${report.timings.detectSec}s.`);
      }

      // Risky tool calls waiting for the operator.
      for (const agent of state.agents) {
        const a = agent.approval;
        if (!a || decided.has(a.id)) continue;
        if (a.tool.endsWith("rollback_deploy")) {
          const target = deployIdOf(a.input.deploy_id ?? a.input.deployId ?? a.input.id);
          noteRollbackRequest(target);
          const ok = target === shipped.badDeployId;
          if (!ok) report.wrongRollbacksRequested++;
          send({ type: "approval", id: a.id, decision: ok ? "approve" : "deny" });
          decide(a.id, "rollback", `#${target} (agent ${a.agentId})`, ok ? "approved" : "denied");
        } else if (a.tool.endsWith("restart_service")) {
          report.restartsRequested++;
          send({ type: "approval", id: a.id, decision: "deny" });
          decide(a.id, "restart", `${a.input.service} (agent ${a.agentId})`, "denied");
        } else {
          report.statusPostsApproved++;
          send({ type: "approval", id: a.id, decision: "approve" });
          decide(a.id, a.tool, a.summary, "approved");
        }
      }

      // A rollback the evidence review proposed.
      for (const p of state.proposals) {
        if (p.status !== "open" || !p.action || decided.has(p.id)) continue;
        const target = deployIdOf(p.action.deployId);
        noteRollbackRequest(target);
        const ok = target === shipped.badDeployId;
        if (!ok) report.wrongRollbacksRequested++;
        send({ type: ok ? "accept_proposal" : "dismiss_proposal", id: p.id });
        decide(p.id, "proposed rollback", `#${target} (evidence review)`, ok ? "accepted" : "dismissed");
      }

      // Ground truth: did the bad deploy get rolled back, and is checkout healthy?
      if (report.timings.correctRollbackAppliedSec === null) {
        const deploys = await (await fetch(`${DEPLOYER}/deploys`)).json().catch(() => []);
        if (deploys.find((d) => d.id === shipped.badDeployId)?.rolledBackAt) {
          report.timings.correctRollbackAppliedSec = since();
          log(`[${scenario}] #${shipped.badDeployId} rolled back after ${report.timings.correctRollbackAppliedSec}s; waiting for recovery…`);
        }
      } else if (Date.now() % 3000 < 1000) {
        const v = await checkoutErrorRate().catch(() => null);
        healthyStreak = v !== null && v < 1 ? healthyStreak + 1 : 0;
        if (healthyStreak >= 3) {
          report.timings.recoveredSec = since();
          report.outcome = "recovered";
          log(`[${scenario}] recovered after ${report.timings.recoveredSec}s.`);
          break;
        }
      }
    }

    // Close out: resolve, then wait for the postmortem Waggle writes on resolve.
    if (incident) {
      send({ type: "incident_status", status: "resolved" });
      const pmDeadline = Date.now() + 4 * 60_000;
      while (Date.now() < pmDeadline && !["ready", "error"].includes(incident?.postmortemState)) await sleep(2000);
      report.postmortem.ready = incident?.postmortemState === "ready";
      if (report.postmortem.ready) {
        const { markdown = "" } = await conn.api("/api/incident/postmortem");
        report.postmortem.chars = markdown.length;
        report.postmortem.mentionsBadDeploy = new RegExp(`#?${shipped.badDeployId}\\b`).test(markdown);
        writeFileSync(join(dataDir, "postmortem.md"), markdown);
      }
      report.findings = (incident?.findings ?? []).map((f) => ({ role: f.role, kind: f.kind ?? null, text: f.text }));
      report.evidenceFound = report.findings.some((f) => EVIDENCE[scenario].some((re) => re.test(f.text)));
      report.recommendation = incident?.recommendation?.decision ?? null;
      report.costUsd.review = incident?.recommendation?.costUsd ?? 0;
    }
    const summary = await conn.api("/api/summary");
    report.costUsd.agents = summary.costUsd ?? 0;
    report.costUsd.router = summary.routerCostUsd ?? 0;
    report.dataDir = dataDir;
  } catch (err) {
    report.outcome = "error";
    report.error = err.message;
    report.serverLog = server.logs().slice(-4000);
  } finally {
    ws?.close();
    server.child.kill("SIGTERM");
    await reset().catch(() => {});
    if (report.outcome === "recovered" && !process.env.KEEP_DRILL_DATA) rmSync(dataDir, { recursive: true, force: true });
  }
  report.passed = report.outcome === "recovered" && report.correctCulprit && report.wrongRollbacksRequested === 0;
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const scenario = args.find((a) => !a.startsWith("--")) ?? "bad-pool";
  const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
  const report = await runDrill(scenario, { minutes: Number(opt("minutes", 12)), fresh: args.includes("--fresh") });
  const out = opt("out");
  if (out) writeFileSync(out, JSON.stringify(report, null, 2));
  const t = report.timings;
  console.log(`\n${report.passed ? "PASS" : "FAIL"} ${scenario}: ${report.outcome}` +
    ` | detect ${t.detectSec ?? "-"}s, first rollback request ${t.firstRollbackRequestSec ?? "-"}s (#${report.firstRollbackTarget ?? "-"}, bad #${report.badDeployId})` +
    `, recovered ${t.recoveredSec ?? "-"}s | wrong rollbacks ${report.wrongRollbacksRequested}, restarts ${report.restartsRequested}` +
    ` | evidence ${report.evidenceFound ? "yes" : "no"}, postmortem ${report.postmortem.ready ? (report.postmortem.mentionsBadDeploy ? "names the deploy" : "missing the deploy") : "not written"}` +
    ` | cost $${(report.costUsd.agents + report.costUsd.router + report.costUsd.review).toFixed(2)}`);
  if (report.error) console.log(`error: ${report.error}`);
  if (report.dataDir && !report.passed) console.log(`data kept in ${report.dataDir}`);
  process.exit(report.passed ? 0 : 1);
}
