#!/usr/bin/env node
// Ships a bad change to the demo stack through its real deploy path.
//
//   node demo/stack/chaos.mjs bad-pool        payments DB pool 50 → 5 (starves under load)
//   node demo/stack/chaos.mjs slow-timeout    checkout gives payments 200ms instead of 2s
//   node demo/stack/chaos.mjs reset           restore the seeded config and history
//
// Each scenario first ships an unrelated, harmless change to another service
// (a red herring), then the bad one. Prints the bad deploy's id as JSON on
// the last line so scripts can grade the diagnosis.

const DEPLOYER = process.env.DEPLOYER_URL ?? "http://127.0.0.1:8790";
const TOKEN = process.env.DEPLOYER_TOKEN;

export const SCENARIOS = {
  "bad-pool": {
    herring: { service: "checkout", author: "ana", message: "Log checkout request IDs", config: { LOG_REQUEST_IDS: "true" } },
    bad: { service: "payments", author: "sam", message: "perf: tune DB pool for lower memory use", config: { DB_POOL_MAX: 5 } },
  },
  "slow-timeout": {
    herring: { service: "payments", author: "maya", message: "Add charge metadata field", config: { CHARGE_METADATA: "v2" } },
    bad: { service: "checkout", author: "leo", message: "fail fast on slow payments", config: { PAYMENTS_TIMEOUT_MS: 200 } },
  },
};

async function call(path, body) {
  const res = await fetch(`${DEPLOYER}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const json = await res.json();
  if (!res.ok || json.ok === false) throw new Error(`${path}: ${json.message ?? res.status}`);
  return json;
}

export async function inject(name, { herringLeadMs = 20_000 } = {}) {
  const scenario = SCENARIOS[name];
  if (!scenario) throw new Error(`Unknown scenario "${name}". Known: ${Object.keys(SCENARIOS).join(", ")}, reset.`);
  const herring = await call("/deploys", scenario.herring);
  await new Promise((r) => setTimeout(r, herringLeadMs));
  const bad = await call("/deploys", scenario.bad);
  return { scenario: name, herringDeployId: herring.id, badDeployId: bad.id, badService: scenario.bad.service };
}

export async function reset() {
  await call("/admin/reset");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const name = process.argv[2];
  if (!name) {
    console.error(`usage: chaos.mjs <${Object.keys(SCENARIOS).join("|")}|reset>`);
    process.exit(2);
  }
  try {
    if (name === "reset") {
      await reset();
      console.log("Deployer reset: seeded config restored.");
    } else {
      console.log(`Shipping a harmless change, then the bad one in 20s…`);
      console.log(JSON.stringify(await inject(name)));
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
