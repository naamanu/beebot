// Which Claude model each part of Waggle uses. Everything defaults to Haiku
// 5.5, the cheapest current model; WAGGLE_MODEL changes all of them at once,
// and a role-specific variable overrides that one role. Read at call time so
// values loaded from .env apply.

export const DEFAULT_MODEL = "claude-haiku-5-5";

export type ModelRole = "agent" | "router" | "review" | "postmortem" | "planner" | "title";

const ROLE_ENV: Record<ModelRole, string> = {
  agent: "AGENT_MODEL", // the investigators and Labs agents
  router: "ROUTER_MODEL", // routing votes and status reports
  review: "REVIEW_MODEL", // the evidence review that proposes rollbacks
  postmortem: "POSTMORTEM_MODEL",
  planner: "PLANNER_MODEL", // Labs task planning
  title: "TITLE_MODEL", // short task titles
};

export function modelFor(role: ModelRole, env: NodeJS.ProcessEnv = process.env): string {
  return env[ROLE_ENV[role]] || env.WAGGLE_MODEL || DEFAULT_MODEL;
}

export function modelSummary(env: NodeJS.ProcessEnv = process.env): string {
  const roles = Object.keys(ROLE_ENV) as ModelRole[];
  const all = roles.map((r) => modelFor(r, env));
  if (all.every((m) => m === all[0])) return `${all[0]} for everything`;
  return roles.map((r) => `${r}: ${modelFor(r, env)}`).join(", ");
}
