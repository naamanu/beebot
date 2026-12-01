// payments: charges a card by doing work inside a Postgres transaction.
// Its connection pool size comes from the deployed config (DB_POOL_MAX).
// Under steady load a pool of 50 is plenty; a pool of 5 starves, requests
// wait for a connection, and after CONNECT_TIMEOUT_MS they fail with 503.

import pg from "pg";
import { inc, log, logSampled, observe, send, serve, setGauge, shortId, watchConfig } from "./lib.mjs";

const QUERY_MS = 300; // the "work" each charge does while holding a connection

let pool = null;
let poolMax = 0;

function makePool(max, connectTimeoutMs) {
  const next = new pg.Pool({ connectionString: process.env.DATABASE_URL, max, connectionTimeoutMillis: connectTimeoutMs, idleTimeoutMillis: 10_000 });
  next.on("error", (err) => log("ERROR", `db: idle client error: ${err.message}`));
  return next;
}

watchConfig({ DB_POOL_MAX: 50, CONNECT_TIMEOUT_MS: 1000 }, (config) => {
  const old = pool;
  pool = makePool(Number(config.DB_POOL_MAX), Number(config.CONNECT_TIMEOUT_MS));
  poolMax = Number(config.DB_POOL_MAX);
  if (old) void old.end().catch(() => {});
});

setInterval(() => {
  if (!pool) return;
  setGauge("db_pool_in_use", pool.totalCount - pool.idleCount);
  setGauge("db_pool_waiting", pool.waitingCount);
  setGauge("db_pool_max", poolMax);
}, 1000).unref();

serve(8080, {
  "POST /charges": async (_req, res) => {
    const started = performance.now();
    const charge = shortId("ch");
    const finish = (status) => {
      inc("http_requests_total", { route: "/charges", status: String(status) });
      observe("http_request_duration_seconds", (performance.now() - started) / 1000, { route: "/charges" });
    };
    let client;
    try {
      client = await pool.connect();
    } catch (err) {
      const waited = Math.round(performance.now() - started);
      log("ERROR", `db: timeout acquiring connection from pool (max=${poolMax}, in_use=${pool.totalCount - pool.idleCount}, waiting=${pool.waitingCount}) after ${waited}ms charge=${charge}`);
      finish(503);
      return send(res, 503, { error: "database unavailable", detail: err.message });
    }
    try {
      await client.query("SELECT pg_sleep($1)", [QUERY_MS / 1000]);
      finish(200);
      logSampled(`POST /charges 200 ${Math.round(performance.now() - started)}ms pool=${poolMax} charge=${charge}`);
      send(res, 200, { charge });
    } catch (err) {
      log("ERROR", `db: query failed: ${err.message} charge=${charge}`);
      finish(500);
      send(res, 500, { error: err.message });
    } finally {
      client.release();
    }
  },
});
