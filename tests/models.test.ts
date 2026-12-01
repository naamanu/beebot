import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_MODEL, modelFor, modelSummary } from "../server/models.ts";

test("every role defaults to Haiku, WAGGLE_MODEL changes all, a role variable overrides one", () => {
  assert.equal(DEFAULT_MODEL, "claude-haiku-5-5");
  for (const role of ["agent", "router", "review", "postmortem", "planner", "title"] as const) assert.equal(modelFor(role, {}), "claude-haiku-5-5");
  assert.equal(modelSummary({}), "claude-haiku-5-5 for everything");
  const env = { WAGGLE_MODEL: "claude-sonnet-5-5", AGENT_MODEL: "claude-opus-5-5" };
  assert.equal(modelFor("agent", env), "claude-opus-5-5");
  assert.equal(modelFor("postmortem", env), "claude-sonnet-5-5");
  assert.match(modelSummary(env), /agent: claude-opus-5-5, router: claude-sonnet-5-5/);
  assert.equal(modelFor("router", { ROUTER_MODEL: "" }), "claude-haiku-5-5", "an empty variable falls back");
});
