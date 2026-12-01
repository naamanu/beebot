// deployer: the demo stack's deploy system. A deploy is a versioned config
// change to one service; services poll GET /config/:service and apply it
// within ~2 seconds. It implements the HTTP contract Waggle's HttpDeployer
// speaks (server/production/deployer.ts):
//
//   GET  /deploys                     history, newest first
//   POST /deploys/:id/rollback        restore the values that deploy changed
//   POST /services/:service/restart   restart the service's container
//   POST /status {status, message}    record a status page post
//
// Plus, for the chaos script: POST /deploys {service, author, message, config}.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { log, readJson, send, serve } from "./lib.mjs";

const STATE = process.env.STATE_FILE ?? "/data/deployer.json";
const TOKEN = process.env.DEPLOYER_TOKEN || null;
const SERVICES = { payments: "http://payments:8080", checkout: "http://checkout:8080" };
const HOUR = 3_600_000;

function seed() {
  const now = Date.now();
  return {
    config: { payments: { DB_POOL_MAX: 50, CONNECT_TIMEOUT_MS: 1000 }, checkout: { PAYMENTS_TIMEOUT_MS: 2000 } },
    deploys: [
      { id: "101", service: "payments", author: "maya", at: now - 3 * HOUR, message: "Initial payments config", changes: { DB_POOL_MAX: [null, 50], CONNECT_TIMEOUT_MS: [null, 1000] }, rolledBackAt: null },
      { id: "102", service: "checkout", author: "leo", at: now - 2 * HOUR, message: "Raise payments timeout to 2s", changes: { PAYMENTS_TIMEOUT_MS: [1500, 2000] }, rolledBackAt: null },
    ],
    status: [],
  };
}

function load() {
  try {
    if (existsSync(STATE)) return JSON.parse(readFileSync(STATE, "utf8"));
  } catch (err) {
    log("ERROR", `state file unreadable, starting fresh: ${err.message}`);
  }
  return seed();
}

let state = load();
function save() {
  mkdirSync(STATE.replace(/\/[^/]+$/, ""), { recursive: true });
  writeFileSync(`${STATE}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${STATE}.tmp`, STATE);
}
save();

const diffOf = (changes) => Object.entries(changes).map(([k, [from, to]]) => `${from === null ? "" : `- ${k}=${from}\n`}+ ${k}=${to}`).join("\n");
const view = (d) => ({ id: d.id, service: d.service, author: d.author, at: d.at, message: d.message, diff: `config/${d.service}.env\n${diffOf(d.changes)}`, rolledBackAt: d.rolledBackAt });

function authorized(req, res) {
  if (!TOKEN || req.headers.authorization === `Bearer ${TOKEN}`) return true;
  send(res, 401, { ok: false, message: "Missing or wrong deployer token." });
  return false;
}

serve(8790, {
  "GET /config/*": async (_req, res, url) => {
    const service = url.pathname.split("/")[2];
    if (!state.config[service]) return send(res, 404, { error: `unknown service ${service}` });
    send(res, 200, state.config[service]);
  },

  "GET /deploys": async (req, res) => {
    if (!authorized(req, res)) return;
    send(res, 200, [...state.deploys].sort((a, b) => b.at - a.at).map(view));
  },

  // Ship a config change (the chaos script uses this).
  "POST /deploys": async (req, res) => {
    if (!authorized(req, res)) return;
    const { service, author = "unknown", message = "config change", config } = await readJson(req);
    if (!state.config[service]) return send(res, 400, { ok: false, message: `Unknown service ${service}.` });
    if (!config || typeof config !== "object" || !Object.keys(config).length) return send(res, 400, { ok: false, message: "config must set at least one key." });
    const changes = Object.fromEntries(Object.entries(config).map(([k, v]) => [k, [state.config[service][k] ?? null, v]]));
    const id = String(Math.max(...state.deploys.map((d) => Number(d.id))) + 1);
    state.deploys.push({ id, service, author, at: Date.now(), message, changes, rolledBackAt: null });
    state.config[service] = { ...state.config[service], ...config };
    save();
    log("INFO", `deploy #${id} to ${service} by ${author}: ${message} (${Object.entries(config).map(([k, v]) => `${k}=${v}`).join(" ")})`);
    send(res, 200, { ok: true, message: `Deployed #${id} to ${service}.`, id });
  },

  "POST /deploys/*": async (req, res, url) => {
    if (!authorized(req, res)) return;
    const [, , id, action] = url.pathname.split("/");
    if (action !== "rollback") return send(res, 404, { ok: false, message: `No action ${action}.` });
    const d = state.deploys.find((x) => x.id === id);
    if (!d) return send(res, 200, { ok: false, message: `No deploy #${id}.` });
    if (d.rolledBackAt) return send(res, 200, { ok: false, message: `Deploy #${id} was already rolled back.` });
    const restored = {};
    for (const [k, [from]] of Object.entries(d.changes)) {
      if (from === null) delete state.config[d.service][k];
      else state.config[d.service][k] = restored[k] = from;
    }
    d.rolledBackAt = Date.now();
    save();
    const what = Object.entries(restored).map(([k, v]) => `${k}=${v}`).join(" ");
    log("WARN", `rolled back deploy #${id} on ${d.service}: restored ${what}`);
    send(res, 200, { ok: true, message: `Rolled back #${id} on ${d.service}: restored ${what}. Services apply it within a few seconds.` });
  },

  "POST /services/*": async (req, res, url) => {
    if (!authorized(req, res)) return;
    const [, , service, action] = url.pathname.split("/");
    if (action !== "restart") return send(res, 404, { ok: false, message: `No action ${action}.` });
    const base = SERVICES[service];
    if (!base) return send(res, 200, { ok: false, message: `Unknown service ${service}.` });
    try {
      const r = await fetch(`${base}/admin/restart`, { method: "POST", signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`status ${r.status}`);
    } catch (err) {
      return send(res, 200, { ok: false, message: `Could not restart ${service}: ${err.message}.` });
    }
    log("WARN", `restarted ${service}`);
    send(res, 200, { ok: true, message: `Restarted ${service}; it is back within a few seconds with its current config.` });
  },

  "POST /status": async (req, res) => {
    if (!authorized(req, res)) return;
    const { status, message } = await readJson(req);
    if (!status || !message) return send(res, 400, { ok: false, message: "status and message are required." });
    state.status.push({ at: Date.now(), status, message });
    save();
    log("INFO", `status page: [${status}] ${message}`);
    send(res, 200, { ok: true, message: `Posted "${status}" to the status page.` });
  },

  "POST /admin/reset": async (req, res) => {
    if (!authorized(req, res)) return;
    state = seed();
    save();
    log("WARN", "deployer reset to the seeded history");
    send(res, 200, { ok: true });
  },
});
