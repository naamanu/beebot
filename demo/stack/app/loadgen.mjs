// loadgen: steady customer traffic against checkout, RPS requests per second.

const TARGET = process.env.TARGET_URL ?? "http://checkout:8080/checkout";
const RPS = Number(process.env.RPS ?? 40);

let inFlight = 0;
setInterval(() => {
  if (inFlight > RPS * 10) return; // don't pile up unbounded work if checkout hangs
  inFlight++;
  fetch(TARGET, { method: "POST", signal: AbortSignal.timeout(10_000) })
    .then((r) => r.arrayBuffer())
    .catch(() => {})
    .finally(() => { inFlight--; });
}, 1000 / RPS);

console.log(`loadgen: ${RPS} rps → ${TARGET}`);
