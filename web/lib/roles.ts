import type { AgentEvent, AgentStatus, FindingKind } from "../../server/types.ts";
import { splitTool } from "@/lib/spans";

// Each investigator keeps one colour everywhere: its avatar, its findings,
// its approvals. Agents are named by role, never by their numeric id.
const ROLES: Record<string, { initial: string; bg: string; dot: string }> = {
  Logs: { initial: "L", bg: "bg-span-agent text-white", dot: "bg-span-agent" },
  Changes: { initial: "C", bg: "bg-span-chat text-white", dot: "bg-span-chat" },
  Metrics: { initial: "M", bg: "bg-span-tool text-white", dot: "bg-span-tool" },
  Comms: { initial: "S", bg: "bg-span-workflow text-white", dot: "bg-span-workflow" },
};

export function roleStyle(role: string | null | undefined): { initial: string; bg: string; dot: string } {
  return (role && ROLES[role]) || { initial: (role ?? "?").slice(0, 1).toUpperCase(), bg: "bg-secondary text-foreground", dot: "bg-muted-foreground" };
}

// Tool calls in the words an incident commander would use.
const TOOL_WORDS: Record<string, string> = {
  list_services: "Listed services",
  list_deploys: "Listed recent deploys",
  get_deploy: "Opened a deploy",
  query_logs: "Read logs",
  get_metrics: "Read a metric",
  search_past_incidents: "Searched past incidents",
  read_findings: "Read team findings",
  add_finding: "Recorded a finding",
  rollback_deploy: "Asked to roll back",
  restart_service: "Asked to restart",
  post_status_update: "Drafted a status update",
};

export function toolWords(name: string): string {
  return TOOL_WORDS[name] ?? name.replaceAll("_", " ");
}

// One short line for "what is it doing now".
export function plainStep(events: AgentEvent[], finished = false): string {
  if (finished) {
    const result = [...events].reverse().find((e) => e.kind === "result" || e.kind === "text");
    if (result) return result.text.replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
  }
  const last = [...events].reverse().find((e) => e.kind === "tool" || e.kind === "text");
  if (!last) return "Getting started";
  if (last.kind === "text") return last.text.replace(/\s+/g, " ").slice(0, 110);
  const { name, detail } = splitTool(last.text);
  return detail && name !== "add_finding" ? `${toolWords(name)}: ${detail}` : toolWords(name);
}

// One bar per step: what kind of step it was.
export function stepTone(e: AgentEvent): "find" | "read" | "wait" | "error" | null {
  if (e.kind === "approval" || e.kind === "steer") return "wait";
  if (e.kind === "error") return "error";
  if (e.kind !== "tool") return null;
  return splitTool(e.text).name === "add_finding" ? "find" : "read";
}

export const STEP_BAR: Record<"find" | "read" | "wait" | "error", string> = {
  find: "bg-span-tool",
  read: "bg-primary/70",
  wait: "bg-span-http",
  error: "bg-span-error",
};

export const FINDING_KIND: Record<FindingKind, { label: string; className: string }> = {
  evidence: { label: "Evidence", className: "bg-span-tool/12 text-span-tool" },
  ruled_out: { label: "Rules out", className: "bg-secondary text-secondary-foreground" },
  impact: { label: "Impact", className: "bg-span-error/10 text-span-error" },
  open_question: { label: "Open question", className: "bg-span-http/12 text-span-http" },
};

export const AGENT_STATUS: Record<AgentStatus, { label: string; className: string }> = {
  starting: { label: "Starting", className: "bg-secondary text-secondary-foreground" },
  working: { label: "Working", className: "bg-primary/10 text-primary" },
  idle: { label: "Done", className: "bg-span-tool/12 text-span-tool" },
  paused: { label: "Stopped", className: "bg-secondary text-secondary-foreground" },
  error: { label: "Error", className: "bg-span-error/10 text-span-error" },
  blocked: { label: "Waiting on you", className: "bg-span-http/12 text-span-http" },
};
