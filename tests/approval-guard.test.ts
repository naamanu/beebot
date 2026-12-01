import assert from "node:assert/strict";
import { test } from "node:test";
import { actionKey, approvalConflict } from "../server/incident/approval-guard.ts";
import { Incident } from "../server/incident/incident.ts";
import { Jamie } from "../server/incident/jamie.ts";
import { SimulatorSource } from "../server/production/simulator.ts";

const none = () => undefined;
const rollback = (id: string) => ({ tool: "rollback_deploy", input: { deploy_id: id } });

test("the same rollback is the same action, with or without the #", () => {
  assert.equal(actionKey(rollback("#482")), actionKey(rollback("482")));
  assert.notEqual(actionKey(rollback("482")), actionKey(rollback("481")));
});

test("a second agent asking for a pending rollback is refused and told who asked", () => {
  const reason = approvalConflict(rollback("#482"), [{ ...rollback("482"), by: "Changes (agent 2)" }], none);
  assert.match(reason ?? "", /Changes \(agent 2\) already asked/);
});

test("different actions still reach the operator", () => {
  assert.equal(approvalConflict(rollback("481"), [{ ...rollback("482"), by: "Changes (agent 2)" }], none), null);
  const status = (message: string) => ({ tool: "post_status_update", input: { status: "investigating", message } });
  assert.equal(approvalConflict(status("We are looking into it."), [{ ...status("Errors at checkout."), by: "Comms (agent 4)" }], none), null);
});

test("a rollback the incident already applied is refused with when it happened", () => {
  const reason = approvalConflict(rollback("482"), [], (id) => (id === "482" ? { at: Date.UTC(2026, 0, 1, 16, 0, 3), by: "Changes (agent 2)" } : undefined));
  assert.match(reason ?? "", /already rolled back at 16:00:03 UTC/);
  assert.match(reason ?? "", /get_metrics/);
});

test("the incident remembers rollbacks it applied, and only successful ones", async () => {
  const source = new SimulatorSource();
  const { badDeployId } = source.demo!.injectOutage(Date.now() - 60_000);
  const incident = new Incident("Checkout errors", "SEV1", new Jamie(undefined), () => {}, source);
  assert.equal(incident.rolledBack(badDeployId), undefined);
  await incident.rollback(`#${badDeployId}`, "Changes (agent 2)");
  assert.equal(incident.rolledBack(badDeployId)?.by, "Changes (agent 2)");
  await incident.rollback("999", "Metrics (agent 3)");
  assert.equal(incident.rolledBack("999"), undefined);
});
