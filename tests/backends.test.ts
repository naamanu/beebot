import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { ComposedSource, RecordedStatusPage } from "../server/production/composed.ts";
import { parseConfig, sourceFromConfig } from "../server/production/config.ts";
import { HttpDeployer } from "../server/production/deployer.ts";
import { createProductionSource } from "../server/production/index.ts";
import { LokiLogs } from "../server/production/loki.ts";
import { PrometheusMetrics } from "../server/production/prometheus.ts";
import type { ProductionSource } from "../server/production/source.ts";

type Handler = (req: IncomingMessage, url: URL, body: string) => { status?: number; json?: unknown; text?: string };

async function fakeBackend(t: TestContext, handler: Handler) {
  const seen: { method: string; url: URL; body: string; headers: IncomingMessage["headers"] }[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url ?? "/", "http://x");
    seen.push({ method: req.method ?? "", url, body, headers: req.headers });
    const r = handler(req, url, body);
    res.writeHead(r.status ?? 200, { "content-type": "application/json" });
    res.end(r.text ?? JSON.stringify(r.json));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { url: `http://127.0.0.1:${address.port}`, seen };
}

const matrix = (result: unknown[]) => ({ status: "success", data: { resultType: "matrix", result } });
const streams = (result: unknown[]) => ({ status: "success", data: { resultType: "streams", result } });

test("Prometheus: substitutes the service, sums multiple series per timestamp and drops NaN", async (t) => {
  const prom = await fakeBackend(t, () => ({
    json: matrix([
      { metric: { pod: "a" }, values: [[100, "1.5"], [105, "NaN"], [110, "2"]] },
      { metric: { pod: "b" }, values: [[100, "0.5"], [110, "1"]] },
    ]),
  }));
  const m = new PrometheusMetrics(prom.url, { error_rate: { description: "error rate (%)", query: 'rate(errors{service="$service"}[1m])' } });
  assert.deepEqual(m.metrics, [{ name: "error_rate", description: "error rate (%)" }]);
  const points = await m.series("checkout", "error_rate", 10, 1_000_000);
  assert.deepEqual(points, [{ t: 100_000, v: 2 }, { t: 110_000, v: 3 }]);
  const q = prom.seen[0]!.url;
  assert.equal(q.pathname, "/api/v1/query_range");
  assert.equal(q.searchParams.get("query"), 'rate(errors{service="checkout"}[1m])');
  assert.equal(Number(q.searchParams.get("end")), 1000);
  assert.equal(Number(q.searchParams.get("start")), 1000 - 600);
  await assert.rejects(m.series("checkout", "latency", 10, 0), /Unknown metric "latency"/);
});

test("Prometheus: errors name the backend and the cause", async (t) => {
  const prom = await fakeBackend(t, () => ({ status: 400, json: { status: "error", error: "parse error at char 5" } }));
  const m = new PrometheusMetrics(prom.url, { up: { description: "up", query: 'up{service="$service"}' } });
  await assert.rejects(m.series("api", "up", 5, Date.now()), /Prometheus \/api\/v1\/query_range returned 400: .*parse error/);
  const dead = new PrometheusMetrics("http://127.0.0.1:1", { up: { description: "up", query: 'up{service="$service"}' } });
  await assert.rejects(dead.series("api", "up", 5, Date.now()), /Prometheus at http:\/\/127\.0\.0\.1:1 is unreachable/);
});

test("Loki: merges streams oldest first, filters text case-insensitively in code, and keeps the newest lines", async (t) => {
  const ns = (ms: number) => String(BigInt(ms) * 1_000_000n);
  const loki = await fakeBackend(t, () => ({
    json: streams([
      { stream: { pod: "a" }, values: [[ns(3000), "ERROR db timeout"], [ns(1000), "INFO ok"]] },
      { stream: { pod: "b" }, values: [[ns(2000), "error: Pool exhausted"]] },
    ]),
  }));
  const logs = new LokiLogs(loki.url, '{service="$service"}');
  const all = await logs.logs("payments", 15, undefined, 10_000, 80);
  assert.deepEqual(all, [
    "1970-01-01T00:00:01.000Z INFO ok",
    "1970-01-01T00:00:02.000Z error: Pool exhausted",
    "1970-01-01T00:00:03.000Z ERROR db timeout",
  ]);
  assert.deepEqual(await logs.logs("payments", 15, "Error", 10_000, 1), ["1970-01-01T00:00:03.000Z ERROR db timeout"]);
  const q = loki.seen[0]!.url;
  assert.equal(q.searchParams.get("query"), '{service="payments"}', "agent text never enters the LogQL query");
  assert.equal(q.searchParams.get("end"), ns(10_000));
  assert.equal(q.searchParams.get("start"), ns(10_000 - 15 * 60_000));
});

test("Deployer: reads deploys, sends actions with the token, and reports failures as results", async (t) => {
  const deploy = { id: "12", service: "payments", author: "sam", at: 5, message: "tune pool", diff: "- 50\n+ 5", rolledBackAt: null };
  const dep = await fakeBackend(t, (req, url) => {
    if (req.method === "GET" && url.pathname === "/deploys") return { json: [deploy] };
    if (url.pathname === "/deploys/12/rollback") return { json: { ok: true, message: "Rolled back #12 to v11." } };
    if (url.pathname === "/status") return { json: { ok: true, message: "Posted." } };
    return { status: 404, json: { error: "no such service" } };
  });
  const d = new HttpDeployer(dep.url, "s3cret");
  assert.deepEqual(await d.deploys(), [deploy]);
  assert.deepEqual(await d.rollback("12"), { ok: true, message: "Rolled back #12 to v11." });
  assert.deepEqual(await d.postStatus("investigating", "Checkout errors"), { ok: true, message: "Posted." });
  const restart = await d.restart("nope/../x");
  assert.equal(restart.ok, false);
  assert.match(restart.message, /404/);
  assert.ok(dep.seen.every((r) => r.headers.authorization === "Bearer s3cret"));
  assert.equal(dep.seen.find((r) => r.url.pathname === "/status")!.body, JSON.stringify({ status: "investigating", message: "Checkout errors" }));
  assert.ok(dep.seen.some((r) => r.url.pathname === "/services/nope%2F..%2Fx/restart"), "service names are path-encoded");
});

test("ComposedSource: missing parts fail clearly instead of pretending", async () => {
  const metrics = { metrics: [{ name: "error_rate", description: "error rate" }], series: async () => [] };
  const source = new ComposedSource({ id: "x", label: "Stack", services: ["api"], health: { service: "api", metric: "error_rate", label: "API errors", thresholdPct: 5 }, metrics });
  assert.equal(source.simulated, false);
  assert.equal((source as ProductionSource).demo, undefined, "real sources have no drills");
  assert.deepEqual(await source.deploys(), []);
  await assert.rejects(source.logs("api", 5), /Logs are not configured for Stack/);
  assert.deepEqual(await source.rollback("1"), { ok: false, message: "Rollbacks are not configured for Stack." });
  assert.equal((await source.restart("api")).ok, false);
  assert.equal((await source.postStatus("x", "y")).ok, false);
  assert.throws(() => new ComposedSource({ id: "x", label: "S", services: ["api"], health: { service: "db", metric: "error_rate", label: "l", thresholdPct: 5 }, metrics }), /not in services/);
  const page = new RecordedStatusPage();
  assert.match((await page.postStatus("investigating", "hi")).message, /locally/);
  assert.equal(page.posts.length, 1);
});

const stackYaml = `
name: Shopfront stack
services: [checkout, payments]
health: { service: checkout, metric: error_rate, label: checkout errors, threshold: 5 }
metrics:
  prometheus:
    url: http://127.0.0.1:9090
    queries:
      error_rate: { description: "error rate (%)", query: 'x{service="$service"}' }
logs:
  loki: { url: http://127.0.0.1:3100, selector: '{service="$service"}' }
deployer: { url: http://127.0.0.1:8790, token: "\${DEPLOYER_TOKEN}" }
`;

test("config: builds a composed source, fills secrets from the environment, and explains mistakes", () => {
  const config = parseConfig(stackYaml, { DEPLOYER_TOKEN: "t0k" });
  assert.ok(!("simulator" in config));
  assert.equal(config.deployer?.token, "t0k");
  assert.equal(config.status, "recorded");
  const source = sourceFromConfig(config);
  assert.equal(source.id, "config:shopfront-stack");
  assert.equal(source.label, "Shopfront stack");
  assert.deepEqual(source.health, { service: "checkout", metric: "error_rate", label: "checkout errors", thresholdPct: 5 });

  assert.throws(() => parseConfig(stackYaml, {}), /environment variable DEPLOYER_TOKEN is not set/);
  assert.throws(() => parseConfig(stackYaml.replace('x{service="$service"}', "up"), { DEPLOYER_TOKEN: "t" }), /must use \$service/);
  assert.throws(() => parseConfig("name: x\nservices: []", {}), /Invalid waggle\.yaml/);
  assert.throws(() => sourceFromConfig(parseConfig(stackYaml.replace("threshold: 5 }", "threshold: 5 }\nstatus: deployer").replace(/deployer: \{.*\}\n/, ""), {})), /needs a deployer/);
  assert.equal(sourceFromConfig(parseConfig("simulator: true")).id, "simulator");
});

test("createProductionSource: simulator by default, config when WAGGLE_CONFIG is set, old variable explained", () => {
  assert.equal(createProductionSource({}).id, "simulator");
  assert.equal(createProductionSource({ PRODUCTION_SOURCE: "simulator" }).id, "simulator");
  assert.throws(() => createProductionSource({ PRODUCTION_SOURCE: "stack" }), /replaced by WAGGLE_CONFIG/);
  assert.throws(() => createProductionSource({ WAGGLE_CONFIG: "/nope/waggle.yaml" }), /Cannot read WAGGLE_CONFIG/);
});
