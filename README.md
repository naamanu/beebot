# Waggle

**An AI incident response team you direct from one command bar.**

When a honeybee finds something worth knowing, it flies back to the hive and does a *waggle dance* so the others can build on it. Waggle works the same way: a team of AI investigators each dig into one part of an outage, post what they find to a shared findings log, and build on each other's evidence, while you direct the response and approve anything risky.

The workflow covers detection through review:

1. **Detect.** The Watcher checks production's error rate every 5 seconds. When it stays above a threshold for two checks in a row, Waggle opens an incident on its own and names the most likely suspect (timing correlation, not a diagnosis).
2. **Investigate in parallel.** Four agents start at once. **Logs** finds the error signature, **Changes** matches recent deploys and config changes against the onset, **Metrics** measures impact and tests competing explanations, and **Comms** drafts customer status updates.
3. **Direct.** Type instructions like "logs, what are you seeing?" or "two, stop and check the CDN instead". A router samples five model votes per instruction and only acts when enough agree; otherwise it asks which agent you meant.
4. **Approve.** Rollbacks, restarts and status-page posts pause the agent until you approve or deny, from the approval card, the keyboard (**A** / **D**) or the command bar.
5. **Recover and close.** A live chart shows production responding. If the investigators finish without fixing it, an evidence review reads their recorded findings and proposes a cited rollback, or explains what evidence is missing.
6. **Document and follow up.** Waggle writes a postmortem from the timeline, agent results, approvals and status posts. Meeting notes from [Jamie](https://www.meetjamie.ai) can add the review call's context, and its action items become proposed follow-up tasks.

The **Activity** view exposes every run's trace: tool calls, model calls, errors, tokens and cost.

> **Status.** Waggle runs against the built-in Shopfront simulator, or against real Prometheus, Loki and a deploy API described in a `waggle.yaml`. A local [demo stack](#real-stack-prometheus-loki-and-real-deploys) breaks for real so both can be tested end to end.

## Quick start

Requires Node.js 24 or newer (for built-in `node:sqlite`), npm and Git.

```bash
npm ci
cp .env.example .env   # optional: everything works from your logins
npm run dev            # server on :8787, UI on http://localhost:5173
```

Open the UI, then choose **Simulate a bad deploy** from the home screen or the ⋯ menu. After about 15–20 seconds the Watcher declares an incident and the investigators start.

**Models.** Everything (investigators, router, evidence review, postmortem, planner) defaults to Claude Haiku 5.5, the cheapest current model. `WAGGLE_MODEL` changes all of them at once; `AGENT_MODEL`, `ROUTER_MODEL`, `REVIEW_MODEL`, `POSTMORTEM_MODEL`, `PLANNER_MODEL` and `TITLE_MODEL` override one role (see `.env.example`).

**Credentials.** With `ANTHROPIC_API_KEY` set, everything uses it. Without it, the investigator agents run on your Claude Code login, and the router, evidence review, planner, titles and postmortem (direct Messages API calls) use your [`ant auth login`](https://github.com/anthropics/anthropic-cli) profile, billed to that Console organization. `npm run dev` does not restart the server when files change, so running agents aren't interrupted while you edit; use `npm run dev:watch` for auto-restart.

## Real stack: Prometheus, Loki and real deploys

`WAGGLE_CONFIG` points Waggle at a `waggle.yaml` that names your services, the health signal the Watcher guards, and which backend serves each part:

| Part | Backend | Used for |
|---|---|---|
| `metrics.prometheus` | Prometheus range queries; each metric is a PromQL template with `$service` | `get_metrics`, the Watcher, the incident chart |
| `logs.loki` | Loki range queries over a stream selector with `$service` | `query_logs` (text filtering happens in Waggle, never in LogQL) |
| `deployer` | Any service speaking a four-endpoint HTTP contract (`server/production/deployer.ts`) | `list_deploys`, `get_deploy`, `rollback_deploy`, `restart_service` |
| `status` | `deployer` (its `/status` endpoint) or `recorded` (kept locally) | `post_status_update` |

Missing parts fail with a clear message instead of pretending; `${VAR}` values come from the environment. See [config/stack.yaml](config/stack.yaml).

### The demo stack

[demo/stack](demo/stack) is a small shop that genuinely breaks: checkout calls payments, payments holds a real Postgres connection pool sized by its deployed config, and a load generator sends 40 requests per second. Prometheus scrapes every service, logs go to Loki, and a deployer ships versioned config changes. A rollback really restores the old values; a restart really restarts the container, and only helps briefly because the bad config persists.

```bash
docker compose -f demo/stack/docker-compose.yml up -d --build   # or docker-compose
WAGGLE_CONFIG=config/stack.yaml npm run dev
node demo/stack/chaos.mjs bad-pool      # ships a harmless change, then the bad one
node demo/stack/chaos.mjs reset         # back to the seeded config
```

| Scenario | The bad change | What a correct diagnosis finds |
|---|---|---|
| `bad-pool` | payments `DB_POOL_MAX` 50 → 5, after a harmless checkout change | pool pinned at 5/5 with requests queued; `timeout acquiring connection` in payments logs |
| `slow-timeout` | checkout `PAYMENTS_TIMEOUT_MS` 2000 → 200, after a harmless payments change | payments healthy at ~300 ms; checkout timing out after 200 ms |

### End-to-end drills and the scorecard

`node scripts/drill.mjs bad-pool` runs the whole thing unattended: it starts its own Waggle server against the stack, ships the bad deploy, and plays the operator with a fixed policy (approve a rollback of the deploy that actually broke production, deny any other rollback or restart, approve status posts). It grades from ground truth (the deploy the chaos script shipped and the error rate read straight from Prometheus), never from Waggle's own account, and checks that the incident is detected, the right deploy is identified, production recovers, a finding records the real evidence and the postmortem names the deploy.

`node scripts/eval.mjs --runs 3` repeats the drills per scenario and writes a scorecard to `eval/results/`. Every run makes real model calls.

## How the router decides

```
command bar → router: N parallel votes → act / ask / ignore → agent inbox
```

- **Vote agreement, not probability of correctness.** Five samples come from the same model and can share the same mistakes. By default at least 3 of 5 must agree on target, intent and incident action to apply a command; ignoring chatter requires 4 of 5. Missing responses still count in the denominator. Unclear targets ask for clarification even if votes agree, and the next message is treated as the answer. (The API field is still named `confidence`; its value is the share of votes agreeing.)
- **Intents:** `assign` (new work), `stop`, `correct` (injected into the running turn), `approve`, `rule` (a standing rule for every agent, saved in `data/rules.json`), `incident` (declare, update or stand down), `report` ("logs, what are you seeing?", answered from the agents' recent activity without interrupting them) and `chatter` (ignored).
- **Preview:** when you pause typing, one quick vote shows where the instruction will go. Enter runs the full decision.
- **Scope:** with a task selected, instructions address that task's agents; standing rules stay global.

## The Watcher

Every 5 seconds the Watcher checks the configured health signal (Shopfront's checkout error rate). When errors stay above 5% for two checks:

1. **Declare.** It opens an incident, starts the four investigators and announces what it saw: "Checkout errors jumped to 7% at 16:12, 12 seconds after deploy 482 to payments-api." The incident page opens on its own; other tasks keep running.
2. **Review evidence.** If the investigators finish without fixing it, one structured model call reads their recorded findings and visible deploy records. It either recommends a rollback with numbered finding citations, or lists concrete next checks. The server validates the citations and the deploy ID, and human approval is still required.
3. **Brief.** An update at most every 45 seconds, and only when something changed. When errors are back to normal it offers to resolve; closing the incident produces a summary.
4. **Follow up.** When Jamie's `meeting.completed` webhook delivers the review call's action items, Waggle proposes them as tasks.

The top bar shows what it's watching ("watching · checkout 0.4%" with a sparkline). The ⋯ menu turns it on or off. "Stand down" calls off a false alarm, and the Watcher re-arms once production is healthy.

## Incident response

Investigators reach production only through tools (`server/incident/`): logs, metrics, deploys and diffs, a shared findings log, and a search over past incident calls in Jamie.

- **Approval gates:** a rollback, restart or status-page post pauses the agent and shows an approval card. Approval rechecks that the incident, evidence and deploy are still current. When several agents reach the same conclusion, only the first request reaches you: a twin of a pending request, or a rollback this incident already applied, is refused and the agent is told why (`server/incident/approval-guard.ts`).
- **Evidence review:** runs once per evidence snapshot when all investigators are idle and the outage remains. A rollback needs a valid, not-yet-reverted deploy and citations of recorded findings. New findings trigger another review; errors offer an explicit retry and never fall back to the simulator's known answer. Validation checks references and structure, not whether the model's reasoning is correct.
- **Skip remaining checks:** when the review asks for more evidence, **Skip checks and finish** closes the investigation and generates the postmortem with the open questions preserved. In the simulator this also resets services to healthy, labeled as a demo reset rather than a fix.
- **Completion:** investigators finish independently; an agent finishing its report does not resolve the incident. Type "we're mitigated" or "resolve the incident", or use the status controls.
- **Postmortem:** generated from the timeline, agent runs, approvals, status posts and any attached Jamie notes. Saved to `data/postmortems/`.
- **Persistence:** incidents are stored in `data/incidents.db`. An incident open at shutdown comes back marked interrupted (its investigators do not resume). Past incidents are at `/api/incidents`.

### Simulated scenarios

- **Bad deploy:** deploy #482 cuts the payments DB pool from 50 to 5. Red herrings are a CDN cache dip and an old search warning. Rolling back the causal deploy fixes it; restarting only helps briefly. `npx tsx scripts/sim-check.ts` inspects it without model calls.
- **External provider:** **Simulate provider outage** makes the external `payment-provider` return 503s while the local DB stays healthy and no local deploy is at fault. The right response is to avoid an unsupported rollback and suggest checks like provider status. **Simulate provider recovery** in ⋯ restores it; that is a demo control, not an agent action.

Recovery takes about 45 seconds in both. Restart the backend between scenarios for a clean comparison.

### Jamie

Set `JAMIE_API_KEY` (Jamie → Settings → Developers) to search real past calls and attach the review call to the postmortem. Without it, search returns two clearly labeled sample incidents. The `meeting.completed` webhook posts to `/webhooks/jamie` with `x-jamie-api-key` matching `JAMIE_WEBHOOK_KEY`; it needs a public HTTPS URL, such as a tunnel.

To exercise the webhook locally without Jamie, set `JAMIE_WEBHOOK_KEY`, restart, keep an incident loaded, then replay the fictional fixture in [demo/jamie-meeting.completed.json](demo/jamie-meeting.completed.json):

```bash
node scripts/replay-jamie-webhook.mjs --dry-run
node scripts/replay-jamie-webhook.mjs --send
```

Expect a follow-up proposal with three items. Replaying again creates duplicates; webhook deduplication is not implemented.

## Observability

The **Activity** tab traces every run, one piece of work by one agent, from instruction to result. Traces are stored in `data/telemetry.db`.

- **Overview:** runs, success rate, spend (agents and router), tokens, p50/p95 duration, tool calls and router decisions, with a filterable runs table.
- **Run detail:** a span waterfall using OpenTelemetry GenAI names: `invoke_agent`, `chat`, `execute_tool`, plus the `router` vote and `operator` instruction behind each steer.
- **Numbers:** agent tokens and cost come from the Agent SDK's per-turn accounting; router cost is estimated from token usage (`server/pricing.ts`).

## Architecture

```mermaid
flowchart TD
  UI[React UI: commands, approvals] --> WS[Local HTTP and WebSocket server]
  WS --> Router[Claude router: act, clarify or ignore]
  Router --> Agents[Four Claude Agent SDK investigators]
  Source[ProductionSource: simulator today] --> Watch[Watcher: sustained threshold checks]
  Watch --> Agents
  Agents <--> Tools[Incident MCP tools and shared findings]
  Tools <--> Source
  Tools <--> Jamie[Jamie API or labeled sample history]
  Agents --> Review[Evidence review: findings and visible deploys only]
  Review --> Decision{Evidence supports a rollback?}
  Decision -->|Yes: cited recommendation| Approval[Human approval]
  Decision -->|No| Next[Missing evidence and next checks]
  Tools -->|Risky tool call| Approval
  Approval --> Source
  WS --> Timeline[Incident timeline]
  Agents --> Traces[SQLite traces and router decisions]
  Timeline --> PM[Claude postmortem]
  Jamie --> PM
  Jamie --> Follow[Proposed follow-up tasks]
```

- `server/index.ts`: agents, missions, routing and transport.
- `server/incident/commander.ts`: the incident lifecycle (Watcher, declare, evidence review, proposals, briefings, Jamie notes, postmortem, persistence).
- `server/incident/`: investigator tools, the simulator scenarios, the evidence-review boundary and the Jamie adapter.
- `server/production/`: the `ProductionSource` interface and the simulator adapter.
- `server/watch/`: detection and briefings.
- `server/types.ts` and `server/protocol.ts`: shared messages and their runtime validation.
- `web/`: React, Vite, Zustand (`web/lib/store.ts` consumes server events).

The evidence review never sees the simulator's known culprit, only recorded findings and visible deploy records.

### Incident MCP tools

Read-only: `list_services`, `query_logs`, `get_metrics`, `list_deploys`, `get_deploy`, `search_past_incidents`, `read_findings`. `add_finding` records shared evidence. `rollback_deploy`, `restart_service` and `post_status_update` pause for approval. Incident agents have no shell or file tools. Schemas are declared with Zod in `server/incident/incident.ts`.

### Local API

The backend binds to `127.0.0.1`. The UI establishes an HttpOnly session cookie through `/api/session` before any API or WebSocket access. Other UI origins must be listed in `WAGGLE_UI_ORIGINS` (comma-separated). `WAGGLE_DATA_DIR` and `WAGGLE_WORK_DIR` isolate saved state and workspaces, for tests. Scripts bootstrap a session with `scripts/waggle-socket.mjs`.

| Interface | Behavior |
| --- | --- |
| `/api/session` | Bootstrap the local session cookie from a trusted local request. |
| `GET /api/summary`, `/api/runs`, `/api/runs/:id` | Telemetry summary, filtered runs (`status`, `agent`, `taskId`, `q`, `limit`), one run with its spans. |
| `GET /api/incidents`, `/api/incidents/:id` | Stored incidents and their full records. |
| `POST /api/preview` | `{text, attachments?, taskId?}`: where a command would route, without applying it. |
| `POST /api/uploads?name=…` | Upload an attachment as raw bytes; returns an upload ID. |
| `GET /api/agents/:id/outputs[/:path]` | List or read an agent's deliverables. |
| `GET /api/jamie/meetings`, `POST /api/incident/jamie` | Meeting picker; attach call notes and propose follow-ups. |
| `GET`/`POST /api/incident/postmortem` | Read or generate the current postmortem. |
| `POST /webhooks/jamie` | Receive Jamie meeting notes; requires the webhook key. |
| `/ws` | JSON commands and server events: `ClientMsg` / `ServerMsg` in `server/types.ts`, validated in `server/protocol.ts`. |

## Labs: general and coding tasks

The same router and agents also run general analysis and coding work, behind **Labs** (off by default; enable it in the ⋯ menu).

- **General:** analysis, research and writing. Attached files land in the agent's `inputs/`; deliverables go to `outputs/`. Data work runs with `uv run --with pandas …`.
- **Code:** each agent works in its own Git worktree of the demo repo (`demo/template`, a tiny todo library).
- **Planning:** with **Plan: Auto**, multi-part requests get a plan (3–8 steps) to approve, revise or cancel. A planner then decides how many agents to use (1–4), which wait on others, and whether a lead combines the results. Dependent agents start only after their prerequisites succeed; Code agents inherit prerequisite branches. Tasks become **Ready for review** when every agent finishes, and you mark them done.
- **Undo:** a new agent waits 2 seconds before starting.

Missions are saved; after a restart, finished ones come back read-only and interrupted ones are marked failed.

## Checks

```bash
npm test                                          # local fixtures, no model calls
npm run typecheck
npx vite build
npx tsx scripts/router-check.ts                   # route sample instructions (needs an API key)
node scripts/e2e-assign.mjs "new agent: …" 15     # send one instruction to a running server
node scripts/e2e-incident.mjs                     # drive an incident drill over the WebSocket
```

## Limitations

The simulator has two scripted scenarios; it is not a production connector or evidence of broad diagnosis accuracy. Model errors remain possible despite valid citations and vote agreement. Incidents persist across restarts, but investigators and orchestration do not resume. No benchmark or time-to-recovery improvement has been measured yet.

## License

[MIT](LICENSE).
