// Several investigators often reach the same conclusion at once. Without a
// guard, each asks to roll back the same deploy, and the operator approves
// the same action two or three times (the #482 run did exactly this). A
// request is refused before it reaches the operator when the same action is
// already waiting for a decision, or when this incident already did it.

export interface ActionRequest {
  tool: string; // without the MCP prefix, e.g. "rollback_deploy"
  input: Record<string, unknown>;
}

export interface PendingRequest extends ActionRequest {
  by: string; // who asked, e.g. "Changes (agent 2)"
}

export interface AppliedRollback {
  at: number;
  by: string;
}

const deployId = (input: Record<string, unknown>) => String(input.deploy_id ?? "").replace("#", "").trim();

// Two requests are the same action when they would do the same thing.
export function actionKey({ tool, input }: ActionRequest): string {
  if (tool === "rollback_deploy") return `rollback:${deployId(input)}`;
  if (tool === "restart_service") return `restart:${String(input.service ?? "").trim()}`;
  if (tool === "post_status_update") return `status:${String(input.status ?? "").trim()}:${String(input.message ?? "").trim()}`;
  return `${tool}:${JSON.stringify(input)}`;
}

const clock = (at: number) => new Date(at).toISOString().slice(11, 19);

// The reason to refuse this request, written for the agent that made it, or
// null when it should go to the operator.
export function approvalConflict(
  request: ActionRequest,
  pending: PendingRequest[],
  rolledBack: (deployId: string) => AppliedRollback | undefined,
): string | null {
  const key = actionKey(request);
  const twin = pending.find((p) => actionKey(p) === key);
  if (twin) {
    return `${twin.by} already asked for this and it is waiting for the incident commander. Do not request it again: keep investigating, or check back after the decision.`;
  }
  if (request.tool === "rollback_deploy") {
    const id = deployId(request.input);
    const done = rolledBack(id);
    if (done) {
      return `Deploy #${id} was already rolled back at ${clock(done.at)} UTC (approved for ${done.by}). The rollout and queue drain take time, so errors can stay high for a minute or two. Watch recovery with get_metrics and query_logs instead of requesting another rollback.`;
    }
  }
  return null;
}
