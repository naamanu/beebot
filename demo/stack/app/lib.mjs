// Shared plumbing for the demo stack's services: Prometheus metrics, logs
// pushed to Loki, config from the deployer, and a tiny HTTP server.
// Plain Node, no frameworks, so the failure modes are easy to read.

import { createServer } from "node:http";

export const SERVICE = process.env.SERVICE ?? "unknown";
const LOKI_URL = process.env.LOKI_URL;
const DEPLOYER_URL = process.env.DEPLOYER_URL;

// --- Metrics -----------------------------------------------------------------

const counters = new Map(); // key → { name, labels, value }
const gauges = new Map();
const BUCKETS = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10];
const histograms = new Map(); // key → { labels, counts[], sum, count }

const key = (name, labels) => `${name}{${Object.entries(labels).map(([k, v]) => `${k}="${v}"`).join(",")}}`;

export function inc(name, labels = {}, by = 1) {
  const all = { service: SERVICE, ...labels };
  const k = key(name, all);
  const c = counters.get(k) ?? { name, labels: all, value: 0 };
  c.value += by;
  counters.set(k, c);
}

export function setGauge(name, value, labels = {}) {
  const all = { service: SERVICE, ...labels };
  gauges.set(key(name, all), { name, labels: all, value });
}

export function observe(name, seconds, labels = {}) {
  const all = { service: SERVICE, ...labels };
  const k = key(name, all);
  const h = histograms.get(k) ?? { name, labels: all, counts: BUCKETS.map(() => 0), sum: 0, count: 0 };
  BUCKETS.forEach((b, i) => { if (seconds <= b) h.counts[i]++; });
  h.sum += seconds;
  h.count++;
  histograms.set(k, h);
}

function exposition() {
  const lines = [];
  for (const c of counters.values()) lines.push(`${key(c.name, c.labels)} ${c.value}`);
  for (const g of gauges.values()) lines.push(`${key(g.name, g.labels)} ${g.value}`);
  for (const h of histograms.values()) {
    BUCKETS.forEach((b, i) => lines.push(`${key(`${h.name}_bucket`, { ...h.labels, le: String(b) })} ${h.counts[i]}`));
    lines.push(`${key(`${h.name}_bucket`, { ...h.labels, le: "+Inf" })} ${h.count}`);
    lines.push(`${key(`${h.name}_sum`, h.labels)} ${h.sum}`);
    lines.push(`${key(`${h.name}_count`, h.labels)} ${h.count}`);
  }
  return lines.join("\n") + "\n";
}

// --- Logs --------------------------------------------------------------------

let pending = [];

export function log(level, message) {
  const line = `${level} ${message}`;
  console.log(`${new Date().toISOString()} ${SERVICE} ${line}`);
  pending.push([String(BigInt(Date.now()) * 1_000_000n), line]);
  if (pending.length > 5000) pending = pending.slice(-5000);
}

// Info lines at a sampled rate, so steady traffic doesn't drown real signal.
let infoCount = 0;
export function logSampled(message, every = 20) {
  if (infoCount++ % every === 0) log("INFO", message);
}

async function flushLogs() {
  if (!LOKI_URL || !pending.length) return;
  const values = pending;
  pending = [];
  try {
    const res = await fetch(`${LOKI_URL}/loki/api/v1/push`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ streams: [{ stream: { service: SERVICE }, values }] }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`Loki ${res.status} ${await res.text()}`);
  } catch (err) {
    pending = [...values, ...pending].slice(-5000); // keep them for the next try
    console.error(`log push failed: ${err.message}`);
  }
}
setInterval(flushLogs, 1000).unref();

// --- Config from the deployer -------------------------------------------------

// Calls onChange(config) whenever the deployed config for this service changes.
export function watchConfig(defaults, onChange) {
  let current = JSON.stringify(defaults);
  onChange(defaults);
  if (!DEPLOYER_URL) return;
  const poll = async () => {
    try {
      const res = await fetch(`${DEPLOYER_URL}/config/${SERVICE}`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return;
      const config = { ...defaults, ...(await res.json()) };
      const next = JSON.stringify(config);
      if (next !== current) {
        current = next;
        log("INFO", `config reloaded: ${Object.entries(config).map(([k, v]) => `${k}=${v}`).join(" ")}`);
        onChange(config);
      }
    } catch {
      // deployer briefly unavailable: keep the current config
    }
  };
  void poll();
  setInterval(poll, 2000).unref();
}

// --- HTTP ----------------------------------------------------------------------

export async function readJson(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

export function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

// routes: { "POST /charges": handler(req, res, url) }. Adds /metrics, /healthz
// and /admin/restart (the process exits; compose restarts the container).
export function serve(port, routes) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const route = `${req.method} ${url.pathname}`;
    try {
      if (route === "GET /metrics") {
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
        return res.end(exposition());
      }
      if (route === "GET /healthz") return send(res, 200, { ok: true });
      if (route === "POST /admin/restart") {
        log("WARN", "restart requested; shutting down");
        send(res, 200, { ok: true });
        await flushLogs();
        setTimeout(() => process.exit(0), 100);
        return;
      }
      const handler = routes[route] ?? Object.entries(routes).find(([r]) => r.endsWith("*") && route.startsWith(r.slice(0, -1)))?.[1];
      if (!handler) return send(res, 404, { error: `no route ${route}` });
      await handler(req, res, url);
    } catch (err) {
      log("ERROR", `${route} crashed: ${err.message}`);
      if (!res.headersSent) send(res, 500, { error: err.message });
    }
  });
  server.listen(port, "0.0.0.0", () => log("INFO", `${SERVICE} listening on :${port}`));
  return server;
}

export const shortId = (prefix) => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
