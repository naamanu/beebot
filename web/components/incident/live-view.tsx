import { Loader2, RotateCcw, Waypoints } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import type { AgentView, Approval, IncidentView, TaskView } from "../../../server/types.ts";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Kbd } from "@/components/ui/kbd";
import { useNow } from "@/hooks/use-now";
import { navigate } from "@/hooks/use-route";
import { AGENT_STATUS, FINDING_KIND, STEP_BAR, plainStep, roleStyle, stepTone } from "@/lib/roles";
import { formatDuration } from "@/lib/spans";
import { useWaggle } from "@/lib/store";
import { cn } from "@/lib/utils";
import { SkipInvestigationButton } from "./recommendation-panel";

// The incident while it runs (and after): the analysis on the left, what
// needs a decision and who is working on the right.
export function IncidentLive({ incident, task }: { incident: IncidentView; task: TaskView }) {
  const all = useWaggle((s) => s.agents);
  const agents = all.filter((a) => task.agentIds.includes(a.id));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-x-10 gap-y-8 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
        <div className="flex min-w-0 flex-col gap-6">
          <ErrorRateCard incident={incident} />
          <WorkingTheory incident={incident} />
          <FindingsFeed incident={incident} />
          <div className="flex justify-end">
            <Button variant="ghost" size="sm" onClick={() => navigate(task.missionId ? `/runs?task=${task.missionId}` : "/runs")}>
              <Waypoints data-icon="inline-start" /> Every model and tool call, in Activity
            </Button>
          </div>
        </div>
        <aside className="flex min-w-0 flex-col gap-8 lg:sticky lg:top-6 lg:self-start">
          <NeedsYou agents={agents} />
          <Investigators agents={agents} />
        </aside>
      </div>
    </div>
  );
}

function SectionHead({ title, note, tone }: { title: string; note?: string; tone?: "wait" }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 border-b pb-2", tone === "wait" ? "border-span-http" : "border-border")}>
      <h2 className={cn("text-[16px] font-semibold", tone === "wait" && "text-span-http")}>{title}</h2>
      {note && <span className="text-[13px] text-muted-foreground">{note}</span>}
    </div>
  );
}

// --- Error rate -------------------------------------------------------------

const chartConfig = { v: { label: "Errors", color: "var(--foreground)" } } satisfies ChartConfig;
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

function ErrorRateCard({ incident }: { incident: IncidentView }) {
  const threshold = useWaggle((s) => s.watch?.thresholdPct ?? 5);
  const data = incident.errorRate;
  const current = data.at(-1)?.v;
  const t0 = data[0]?.t ?? 0;
  const actions = incident.timeline.filter((e) => e.kind === "action" && e.at >= t0 && /Rolled back|Restarted|Demo reset:/.test(e.text));
  const label = incident.healthLabel ?? "checkout errors";
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[16px] font-semibold first-letter:uppercase">{label}</CardTitle>
        <CardDescription>acts above {threshold}% · last 15 minutes</CardDescription>
        {current !== undefined && (
          <CardAction className="text-right">
            <p className={cn("text-3xl leading-none font-semibold tracking-tight tabular-nums", current >= threshold ? "text-span-error" : "text-span-tool")}>{current.toFixed(1)}%</p>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {data.length < 2 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Collecting the first readings…</p>
        ) : (
          <ChartContainer config={chartConfig} className="aspect-auto h-[220px] w-full" aria-label={`${label} over the last 15 minutes, now ${current?.toFixed(1)}%`}>
            <AreaChart data={data} margin={{ top: 18, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} scale="time" tickFormatter={(t: number) => clock(t).slice(0, 5)} tickLine={false} axisLine={false} minTickGap={48} />
              <YAxis width={40} tickLine={false} axisLine={false} tickFormatter={(v: number) => `${v}%`} domain={[0, (max: number) => Math.max(10, Math.ceil(max / 5) * 5)]} />
              <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, p) => clock(Number(p?.[0]?.payload?.t))} formatter={(v) => `${Number(v).toFixed(1)}%`} />} />
              <ReferenceLine y={threshold} stroke="var(--span-error)" strokeDasharray="4 4" />
              {incident.declaredAt >= t0 && <ReferenceLine x={incident.declaredAt} stroke="var(--muted-foreground)" strokeDasharray="2 3" label={{ value: "declared", position: "insideTopRight", fontSize: 11, fill: "var(--muted-foreground)" }} />}
              {actions.map((a) => (
                <ReferenceLine key={a.at} x={a.at} stroke="var(--primary)" strokeWidth={2} label={{ value: /Rolled back/.test(a.text) ? "rollback" : /Restarted/.test(a.text) ? "restart" : "demo reset", position: "insideTopLeft", fontSize: 11, fill: "var(--primary)" }} />
              ))}
              <Area dataKey="v" type="linear" stroke="var(--color-v)" strokeWidth={2.25} fill="var(--honey)" fillOpacity={0.45} isAnimationActive={false} />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}

// --- Working theory ---------------------------------------------------------

type Finding = IncidentView["findings"][number];

function WorkingTheory({ incident }: { incident: IncidentView }) {
  const connected = useWaggle((s) => s.connected);
  const send = useWaggle((s) => s.send);
  const review = incident.recommendation;
  const decision = review?.state === "ready" ? review.decision : undefined;
  const byKind = (kind: Finding["kind"]) => incident.findings.filter((f) => f.kind === kind);
  // Findings recorded before kinds existed: show each investigator's latest instead.
  const untagged = !incident.findings.some((f) => f.kind);
  const latest = [...new Map(incident.findings.map((f) => [f.role, f])).values()];
  const cited = decision ? decision.findingIds.map((id) => incident.findings[id - 1]).filter((f): f is Finding => !!f) : untagged ? latest : byKind("evidence");
  const open = [...(decision?.missingEvidence ?? []), ...byKind("open_question").map((f) => f.text)];
  const agree = new Set(cited.map((f) => f.role)).size;

  const headline = incident.skippedInvestigation
    ? "Investigation closed with open questions."
    : decision?.action === "rollback"
      ? decision.reason
      : decision
        ? `More evidence is needed before a fix. ${decision.reason}`
        : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[16px] font-semibold">Working theory</CardTitle>
        <CardDescription>
          {review?.state === "reviewing" ? (
            <span className="inline-flex items-center gap-1.5"><Loader2 className="size-3.5 animate-spin" /> Reviewing the findings…</span>
          ) : decision ? (
            `From the evidence review${agree ? ` · backed by ${agree} investigator${agree === 1 ? "" : "s"}` : ""}`
          ) : (
            "The evidence review runs when the investigators go quiet. So far:"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {headline && <p className="text-[20px] leading-snug font-semibold tracking-tight">{headline}</p>}
        {review?.state === "error" && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>The evidence review failed: {review.error}</span>
            <Button variant="outline" size="sm" disabled={!connected} onClick={() => send({ type: "retry_recommendation" })}>
              <RotateCcw data-icon="inline-start" /> Retry
            </Button>
          </div>
        )}
        {untagged && !decision ? (
          <div className="border-t border-border">
            <TheoryColumn title="Latest from each investigator" tone="text-foreground" items={latest.map((f) => `${f.role}: ${f.text}`)} empty="Nothing recorded yet" first />
          </div>
        ) : (
          <div className="grid grid-cols-1 border-t border-border sm:grid-cols-3">
          <TheoryColumn title={decision ? `Supports it · ${cited.length}` : untagged ? "Latest from each investigator" : `Evidence · ${cited.length}`} tone="text-span-tool" items={cited.map((f) => f.text)} empty="Nothing yet" first />
          <TheoryColumn title="Ruled out" tone="text-muted-foreground" items={byKind("ruled_out").map((f) => f.text)} empty="Nothing ruled out yet" />
          <TheoryColumn title="Still open" tone="text-span-http" items={incident.skippedInvestigation?.openQuestions ?? open} empty="No open questions" />
          </div>
        )}
        {decision?.action === "investigate" && incident.canSkipInvestigation && incident.status !== "resolved" && (
          <div><SkipInvestigationButton incidentId={incident.id} /></div>
        )}
      </CardContent>
    </Card>
  );
}

function TheoryColumn({ title, tone, items, empty, first = false }: { title: string; tone: string; items: string[]; empty: string; first?: boolean }) {
  return (
    <div className={cn("py-3 sm:px-4", first ? "sm:pl-0" : "border-t border-border sm:border-t-0 sm:border-l")}>
      <p className={cn("text-[13px] font-semibold", tone)}>{title}</p>
      {items.length ? (
        <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-4 text-[14px] leading-snug">
          {items.slice(0, 5).map((t, i) => <li key={i}>{t}</li>)}
        </ul>
      ) : (
        <p className="mt-2 text-[14px] text-muted-foreground">{empty}</p>
      )}
    </div>
  );
}

// --- Findings ---------------------------------------------------------------

function FindingsFeed({ incident }: { incident: IncidentView }) {
  const roles = new Set(incident.findings.map((f) => f.role)).size;
  const items = incident.findings.map((f, i) => ({ ...f, n: i + 1 })).reverse();
  return (
    <section>
      <SectionHead title="Findings" note={items.length ? `${items.length} from ${roles} investigator${roles === 1 ? "" : "s"}, newest first` : undefined} />
      {items.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">Investigators record what they find here.</p>
      ) : (
        <ol>
          {items.map((f) => {
            const kind = f.kind ? FINDING_KIND[f.kind] : null;
            return (
              <li key={f.n} className="grid grid-cols-[76px_minmax(0,1fr)] gap-x-4 border-b border-border/70 py-3">
                <time className="font-mono text-[12.5px] leading-6 text-muted-foreground tabular-nums">{clock(f.at)}</time>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("size-2 rounded-full", roleStyle(f.role).dot)} />
                    <span className="text-[13.5px] font-semibold">{f.role}</span>
                    {kind && <Badge className={cn("rounded-sm font-medium", kind.className)}>{kind.label}</Badge>}
                    <span className="font-mono text-[11.5px] text-muted-foreground">#{f.n}</span>
                  </div>
                  <p className="mt-1 text-[14.5px] leading-snug">{f.text}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// --- Needs you --------------------------------------------------------------

function NeedsYou({ agents }: { agents: AgentView[] }) {
  // Group identical requests so one decision covers them.
  const groups = new Map<string, { approval: Approval; askers: AgentView[] }>();
  for (const a of agents) {
    if (!a.approval) continue;
    const g = groups.get(a.approval.summary);
    if (g) g.askers.push(a);
    else groups.set(a.approval.summary, { approval: a.approval, askers: [a] });
  }
  const list = [...groups.values()];
  return (
    <section className="flex flex-col gap-3">
      <SectionHead title={list.length ? "Needs you" : "Decisions"} tone={list.length ? "wait" : undefined} />
      {list.length === 0 && <p className="text-sm text-muted-foreground">Nothing is waiting for you. Rollbacks, restarts and status posts stop here first.</p>}
      {list.map((g, i) => <DecisionCard key={g.approval.id} approval={g.approval} askers={g.askers} shortcut={i === 0} />)}
    </section>
  );
}

function DecisionCard({ approval, askers, shortcut }: { approval: Approval; askers: AgentView[]; shortcut: boolean }) {
  const send = useWaggle((s) => s.send);
  const connected = useWaggle((s) => s.connected);
  const setFocus = useWaggle((s) => s.setFocus);
  const [first, ...rest] = askers;
  const decide = (decision: "approve" | "deny") => {
    send({ type: "approval", id: approval.id, decision });
    // Twins of the same request: one decision answers them all.
    for (const a of rest) if (a.approval) send({ type: "approval", id: a.approval.id, decision: "deny" });
  };
  const post = approval.tool === "post_status_update";
  const title = post ? "Post a status update" : approval.summary;
  return (
    <div className="flex flex-col gap-3 rounded-2xl border-2 border-ink bg-honey p-4 text-ink shadow-hard">
      <div>
        <p className="text-[16px] font-semibold">{title}</p>
        <p className="mt-0.5 text-[13.5px] text-ink/75">
          Asked by {first?.role ?? `agent ${approval.agentId}`}
          {rest.length > 0 && `; ${rest.map((a) => a.role ?? `agent ${a.id}`).join(" and ")} asked for the same`}
          {post && ` · ${String(approval.input.status ?? "")}`}
        </p>
      </div>
      {post && <blockquote className="rounded-xl border-2 border-ink bg-paper p-3 text-[14px] leading-snug">{String(approval.input.message ?? "")}</blockquote>}
      <div className="flex items-center gap-1.5">
        {askers.map((a) => (
          <Avatar key={a.id} className="size-6"><AvatarFallback className={cn("font-mono text-[11px]", roleStyle(a.role).bg)}>{roleStyle(a.role).initial}</AvatarFallback></Avatar>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!connected} onClick={() => decide("approve")}>
          {post ? "Post it" : "Approve"} {shortcut && <Kbd className="bg-primary-foreground/20 text-primary-foreground">A</Kbd>}
        </Button>
        <Button variant="outline" className="bg-paper" disabled={!connected} onClick={() => decide("deny")}>
          {post ? "Don't post" : "Deny"} {shortcut && <Kbd>D</Kbd>}
        </Button>
        {first && <Button variant="ghost" className="hover:bg-ink/10" onClick={() => setFocus(first.id)}>See evidence</Button>}
      </div>
    </div>
  );
}

// --- Investigators ----------------------------------------------------------

function Investigators({ agents }: { agents: AgentView[] }) {
  const working = agents.filter((a) => a.status === "working" || a.status === "starting").length;
  return (
    <section>
      <SectionHead title="Investigators" note={working ? `${working} working` : agents.length ? "all finished" : undefined} />
      <ul>
        {agents.map((a) => <InvestigatorRow key={a.id} agent={a} />)}
      </ul>
      {agents.length > 0 && <p className="mt-3 text-[12.5px] text-muted-foreground">One bar per step: green found something, blue read data, amber waited on you.</p>}
    </section>
  );
}

function InvestigatorRow({ agent }: { agent: AgentView }) {
  const setFocus = useWaggle((s) => s.setFocus);
  const send = useWaggle((s) => s.send);
  const live = agent.status === "working" || agent.status === "starting" || !!agent.startsAt;
  const now = useNow(1000, live);
  const role = roleStyle(agent.role);
  const steps = agent.events.map(stepTone).filter((t): t is NonNullable<typeof t> => t !== null);
  const findings = steps.filter((t) => t === "find").length;
  const first = agent.events[0]?.at;
  const elapsed = first ? (live ? now : (agent.events.at(-1)?.at ?? now)) - first : 0;
  const status = agent.startsAt ? { label: "About to start", className: AGENT_STATUS.starting.className } : AGENT_STATUS[agent.status];
  const name = agent.role ?? `Agent ${agent.id}`;
  return (
    <li className="border-b border-border/70">
      <div className="flex items-start gap-3 py-3.5">
        <button type="button" onClick={() => setFocus(agent.id)} aria-label={`Open ${name}`} className="flex min-w-0 flex-1 items-start gap-3 rounded-md text-left focus-visible:outline-2 focus-visible:outline-ring">
          <Avatar className="size-9"><AvatarFallback className={cn("font-mono text-[13px] font-semibold", role.bg)}>{role.initial}</AvatarFallback></Avatar>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="text-[15px] font-semibold">{name}</span>
              <Badge className={cn("ml-auto rounded-sm font-semibold", status.className)}>{status.label}</Badge>
            </span>
            <span className="mt-0.5 line-clamp-2 block text-[13.5px] leading-snug text-foreground/80">{agent.status === "blocked" && agent.approval ? agent.approval.summary : plainStep(agent.events, agent.status === "idle")}</span>
            {steps.length > 0 && (
              <span className="mt-2 flex flex-wrap gap-[3px]" aria-hidden>
                {steps.slice(-28).map((t, i) => <span key={i} className={cn("h-1 w-3 rounded-full", STEP_BAR[t])} />)}
              </span>
            )}
            <span className="mt-1.5 block font-mono text-[12px] text-muted-foreground">
              {steps.length} steps · {findings} finding{findings === 1 ? "" : "s"} · {formatDuration(elapsed)}
            </span>
          </span>
        </button>
        {agent.startsAt && (
          <Button size="xs" variant="outline" onClick={() => send({ type: "cancel_start", id: agent.id })}>
            Undo {Math.max(0, Math.ceil((agent.startsAt - now) / 1000))}s
          </Button>
        )}
      </div>
    </li>
  );
}
