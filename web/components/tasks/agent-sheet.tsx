import { useState } from "react";
import { ArrowUp, Check, Square, Undo2, Waypoints, WrapText } from "lucide-react";
import { toast } from "sonner";
import type { AgentView } from "../../../server/types.ts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AGENT_STATUS, FINDING_KIND, roleStyle } from "@/lib/roles";
import { Timeline } from "@/components/agent-timeline";
import { ApprovalCard } from "@/components/incident/approval-card";
import { OutputsPanel, useOutputs } from "@/components/outputs-panel";
import { useNow } from "@/hooks/use-now";
import { useTasks } from "@/hooks/use-tasks";
import { navigate } from "@/hooks/use-route";
import { agentName, formatDuration } from "@/lib/spans";
import { useWaggle } from "@/lib/store";
import { cn } from "@/lib/utils";

// The inspector has its own composer so its modal focus boundary contains
// everything needed to review and steer this agent.
export function AgentSheet() {
  const focused = useWaggle((s) => s.focused);
  const agents = useWaggle((s) => s.agents);
  const setFocus = useWaggle((s) => s.setFocus);
  const agent = agents.find((a) => a.id === focused) ?? null;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  return (
    <Sheet open={!!agent} onOpenChange={(open) => !open && setFocus(null)}>
      <SheetContent className="gap-0 p-0" style={{ width: "min(48rem, 100vw)", maxWidth: "100vw" }}>
        {agent && (
          <AgentDetail
            key={agent.id}
            agent={agent}
            draft={drafts[agent.id] ?? ""}
            onDraftChange={(text) => setDrafts((previous) => ({ ...previous, [agent.id]: text }))}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function AgentDetail({ agent, draft, onDraftChange }: { agent: AgentView; draft: string; onDraftChange: (text: string) => void }) {
  const send = useWaggle((s) => s.send);
  const connected = useWaggle((s) => s.connected);
  const focusedOutput = useWaggle((s) => s.focusedOutput);
  const incident = useWaggle((s) => s.incident);
  const live = agent.status === "working" || agent.status === "starting";
  const now = useNow(1000, live);
  const outputs = useOutputs(agent).data ?? [];
  const task = useTasks().find((candidate) => candidate.kind === "work" && candidate.agentIds.includes(agent.id));
  const investigator = agent.template === "incident";
  const findings = investigator && incident ? incident.findings.map((f, i) => ({ ...f, n: i + 1 })).filter((f) => f.agentId === agent.id).reverse() : [];
  const [tab, setTab] = useState<string>(focusedOutput || (outputs.length && !live) ? "outputs" : "activity");
  const first = agent.events[0]?.at;
  const elapsed = first ? (live ? now : (agent.events.at(-1)?.at ?? now)) - first : 0;
  const status = AGENT_STATUS[agent.status];
  const steps = agent.events.filter((e) => e.kind === "tool").length;
  const role = roleStyle(agent.role);
  const stats: [string, string][] = [
    ["Running", formatDuration(elapsed)],
    ["Steps", String(steps)],
    ...(investigator ? [["Findings", String(findings.length)] as [string, string]] : []),
    ["Cost", `$${agent.costUsd.toFixed(3)}`],
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SheetHeader className="gap-4 p-5 pr-12 pb-0">
        <div className="flex items-start gap-3">
          <Avatar className="size-10"><AvatarFallback className={cn("font-mono text-sm font-semibold", role.bg)}>{role.initial}</AvatarFallback></Avatar>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle className="text-[22px] font-semibold tracking-tight">{agentName(agent)}</SheetTitle>
              <Badge className={cn("rounded-sm font-semibold", status.className)}>{agent.startsAt ? "About to start" : status.label}</Badge>
            </div>
            <SheetDescription className="mt-0.5 line-clamp-2 break-words text-[13.5px]">{agent.title ?? agent.task}</SheetDescription>
          </div>
        </div>
        <dl className="grid border-y border-border" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
          {stats.map(([label, value], i) => (
            <div key={label} className={cn("py-2.5", i > 0 && "border-l border-border pl-3.5")}>
              <dt className="text-[12.5px] text-muted-foreground">{label}</dt>
              <dd className="text-lg font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          {task?.status === "ready" && (
            <Button size="sm" disabled={!connected} onClick={() => send({ type: "complete_task", taskId: task.id })} title={`Accept the reviewed result and finish “${task.title}”`}>
              <Check data-icon="inline-start" /> Mark task done
            </Button>
          )}
          {agent.startsAt && (
            <Button size="sm" variant="outline" disabled={!connected} onClick={() => send({ type: "cancel_start", id: agent.id })}>
              <Undo2 data-icon="inline-start" /> Cancel before it starts
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={!connected || agent.status !== "working"} onClick={() => send({ type: "control", id: agent.id, action: "stop" })}>
            <Square data-icon="inline-start" /> Stop
          </Button>
          {!investigator && (
            <Button
              size="sm"
              variant="outline"
              disabled={!connected || !!agent.startsAt}
              title="Tell it to finish up: make sure tests pass, then commit"
              onClick={() => send({ type: "control", id: agent.id, action: "approve" })}
            >
              <WrapText data-icon="inline-start" /> Wrap up
            </Button>
          )}
          {agent.runId && (
            <Button size="sm" variant="ghost" onClick={() => navigate(`/runs/${agent.runId}`)}>
              <Waypoints data-icon="inline-start" /> Open trace
            </Button>
          )}
        </div>
        {agent.approval && <ApprovalCard approval={agent.approval} label={agentName(agent)} />}
        <Tabs value={tab} onValueChange={setTab} className="gap-0">
          <TabsList variant="line" className="h-auto">
            <TabsTrigger value="activity" className="px-3 py-2">Activity</TabsTrigger>
            {investigator && <TabsTrigger value="findings" className="px-3 py-2">Findings <span className="font-mono text-[11px] text-muted-foreground">{findings.length}</span></TabsTrigger>}
            {investigator && <TabsTrigger value="brief" className="px-3 py-2">Brief</TabsTrigger>}
            {agent.template === "general" && <TabsTrigger value="outputs" className="px-3 py-2">Outputs {outputs.length > 0 && <span className="font-mono text-[11px] text-muted-foreground">{outputs.length}</span>}</TabsTrigger>}
          </TabsList>
        </Tabs>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col border-t border-border">
        {tab === "outputs" && agent.template === "general" ? (
          <div className="flex min-h-0 flex-1 p-3 [&>aside]:w-full [&>aside]:ring-0">
            <OutputsPanel agent={agent} initialFile={focusedOutput} />
          </div>
        ) : tab === "findings" ? (
          <ScrollArea className="min-h-0 flex-1">
            <ol className="px-5 py-2">
              {findings.length === 0 && <li className="py-4 text-sm text-muted-foreground">No findings recorded yet.</li>}
              {findings.map((f) => (
                <li key={f.n} className="border-b border-border/70 py-3">
                  <div className="flex items-center gap-2">
                    <time className="font-mono text-[12px] text-muted-foreground">{new Date(f.at).toLocaleTimeString()}</time>
                    {f.kind && <Badge className={cn("rounded-sm font-medium", FINDING_KIND[f.kind].className)}>{FINDING_KIND[f.kind].label}</Badge>}
                    <span className="font-mono text-[11.5px] text-muted-foreground">#{f.n}</span>
                  </div>
                  <p className="mt-1 text-[14.5px] leading-snug">{f.text}</p>
                </li>
              ))}
            </ol>
          </ScrollArea>
        ) : tab === "brief" ? (
          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-4 px-5 py-4 text-[15px] leading-relaxed">
              <div><p className="text-[13px] font-semibold text-muted-foreground">Task</p><p className="mt-1 whitespace-pre-wrap">{agent.task}</p></div>
              <div><p className="text-[13px] font-semibold text-muted-foreground">Needs your approval for</p><p className="mt-1">Rollbacks, restarts and status-page posts.</p></div>
            </div>
          </ScrollArea>
        ) : (
          <Timeline events={agent.events} />
        )}
      </div>
      <form
        className="shrink-0 border-t border-border bg-card p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft.trim() || agent.startsAt) return;
          if (!send({ type: "direct", id: agent.id, text: draft.trim() })) {
            toast.error("Message not sent. Reconnecting; your draft is saved.");
            return;
          }
          onDraftChange("");
        }}
      >
        <label htmlFor="agent-message" className="mb-2 block text-xs font-medium">Message {agentName(agent)} directly</label>
        <div className="flex items-end gap-2 rounded-xl border border-input bg-background p-2 focus-within:ring-2 focus-within:ring-ring/50">
          <textarea
            id="agent-message"
            data-agent-input
            rows={2}
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder="Give a correction or ask a follow-up…"
            className="max-h-36 min-h-12 min-w-0 flex-1 resize-y bg-transparent px-1 py-1 text-sm outline-none"
            aria-describedby="agent-message-hint"
          />
          <Button type="submit" size="icon" disabled={!connected || !draft.trim() || !!agent.startsAt} aria-label={`Send to ${agentName(agent)}`}>
            <ArrowUp />
          </Button>
        </div>
        <p id="agent-message-hint" className="mt-2 text-[11px] text-muted-foreground" role="status">
          {!connected ? "Reconnecting. Your draft will stay here." : agent.startsAt ? "Messaging is available once this agent starts." : "Sent only to this agent · Enter to send · Shift+Enter for a new line"}
        </p>
      </form>
    </div>
  );
}
