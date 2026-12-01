// checkout: the customer-facing service. Each checkout charges the card
// through payments; when payments fails or is slow, checkout fails too.

import { inc, log, logSampled, observe, send, serve, shortId, watchConfig } from "./lib.mjs";

const PAYMENTS_URL = process.env.PAYMENTS_URL ?? "http://payments:8080";
let timeoutMs = 2000;

watchConfig({ PAYMENTS_TIMEOUT_MS: 2000 }, (config) => { timeoutMs = Number(config.PAYMENTS_TIMEOUT_MS); });

serve(8080, {
  "POST /checkout": async (_req, res) => {
    const started = performance.now();
    const order = shortId("or");
    const finish = (status) => {
      inc("http_requests_total", { route: "/checkout", status: String(status) });
      observe("http_request_duration_seconds", (performance.now() - started) / 1000, { route: "/checkout" });
    };
    try {
      const r = await fetch(`${PAYMENTS_URL}/charges`, { method: "POST", signal: AbortSignal.timeout(timeoutMs) });
      const ms = Math.round(performance.now() - started);
      if (!r.ok) {
        log("ERROR", `upstream payments POST /charges ${r.status} after ${ms}ms order=${order}`);
        finish(502);
        return send(res, 502, { error: "payment failed" });
      }
      finish(200);
      logSampled(`POST /checkout 200 ${ms}ms order=${order}`);
      send(res, 200, { order });
    } catch (err) {
      const ms = Math.round(performance.now() - started);
      const timedOut = err.name === "TimeoutError";
      log("ERROR", `upstream payments POST /charges ${timedOut ? `timed out after ${ms}ms` : `failed: ${err.cause?.code ?? err.message}`} order=${order}`);
      finish(504);
      send(res, 504, { error: "payment timed out" });
    }
  },
});
