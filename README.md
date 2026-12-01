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

> **Status.** Waggle runs against the built-in Shopfront simulator, or against real Prometheus, Loki and a deploy API described in a `waggle.yaml`. A local [demo stack](#the-demo-stack) breaks for real, and an unattended [drill](#end-to-end-drills-and-the-scorecard) checks the whole loop against it. Both current scenarios pass on Haiku 5.5 at about $0.05–0.10 per incident; see [Results](#results).

## Quick start

Requires Node.js 24 or newer (for built-in `node:sqlite`), npm and Git.

```bash
npm ci
cp .env.example .env   # optional: everything works from your logins
npm run dev            # server on :8787, UI on http://localhost:5173
```

Open the UI, then choose **Simulate a bad deploy** from the home screen or the ⋯ menu. After about 15–20 seconds the Watcher declares an incident and the investigators start.

**Models.** Everything (investigators, router, evidence review, postmortem, planner, titles) defaults to Claude Haiku 5.5, the cheapest current model. On the demo stack a full incident, from detection to postmortem, costs about $0.05–0.10 in estimated usage, against $1.30–2.90 with Opus investigators. `WAGGLE_MODEL` changes every role at once; a role variable overrides just that role (see [Configuration](#configuration)). The server prints the models it is using at startup.

**Credentials.** With `ANTHROPIC_API_KEY` set, everything uses it. Without it, the investigator agents run on your Claude Code login, and the router, evidence review, planner, titles and postmortem (direct Messages API calls) use your [`ant auth login`](https://github.com/anthropics/anthropic-cli) profile, billed to that Console organization. `npm run dev` does not restart the server when files change, so running agents aren't interrupted while you edit; use `npm run dev:watch` for auto-restart.

## Real stack: Prometheus, Loki and real deploys

`WAGGLE_CONFIG` points Waggle at a `waggle.yaml` that names your services, the health signal the Watcher guards, and which backend serves each part:

| Part | Backend | Used for |
|---|---|---|
| `metrics.prometheus` | Prometheus range queries; each metric is a PromQL template with `$service` | `get_metrics`, the Watcher, the incident chart |
| `logs.loki` | Loki range queries over a stream selector with `$service` | `query_logs` (text filtering happens in Waggle, never in LogQL) |
| `deployer` | Any service speaking a four-endpoint HTTP contract (`server/production/deployer.ts`) | `list_deploys`, `get_deploy`, `rollback_deploy`, `restart_service` |
| `status` | `deployer` (its `/status` endpoint) or `recorded` (kept locally) | `post_status_update` |

Missing parts fail with a clear message instead of pretending: without `logs`, `query_logs` says logs aren't configured; without `deployer`, there are no deploys and rollbacks and restarts are refused. `${VAR}` values are read from the environment, and a missing variable is an error at startup. Unset, `WAGGLE_CONFIG` means the simulator ([config/simulator.yaml](config/simulator.yaml) says so explicitly).

### Connecting your own system

A minimal `waggle.yaml` (the full example is [config/stack.yaml](config/stack.yaml)):

```yaml
name: My shop
services: [checkout, payments]

health:                    # what the Watcher guards
  service: checkout
  metric: error_rate       # must be one of the metrics below
  label: checkout errors   # used in announcements
  threshold: 5             # percent; two checks above it open an incident

metrics:
  prometheus:
    url: http://prometheus.internal:9090
    queries:               # every query must contain $service
      error_rate:
        description: "error_rate (% of requests returning 5xx)"
        query: '100 * (sum(rate(http_requests_total{service="$service",status=~"5.."}[1m])) or vector(0)) / clamp_min(sum(rate(http_requests_total{service="$service"}[1m])), 0.001)'
      p95_latency_ms:
        description: "p95 latency in ms"
        query: '1000 * histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{service="$service"}[1m])))'

logs:                      # optional
  loki:
    url: http://loki.internal:3100
    selector: '{app="$service"}'

deployer:                  # optional
  url: https://deploys.internal
  token: ${DEPLOYER_TOKEN}

status: recorded           # or "deployer" to post through its /status endpoint
```

Metric descriptions are what the agents read, so say what the number means and its unit. A query returning several series is summed per timestamp. Use `or vector(0)` for error rates, so a healthy service reads 0% rather than "no data".

**The deployer contract.** Waggle doesn't talk to a specific deploy tool. It needs four endpoints, which a thin wrapper around CI, Argo, an internal tool or a script can provide:

| Endpoint | Returns |
|---|---|
| `GET /deploys` | `[{id, service, author, at, message, diff, rolledBackAt}]`, times in epoch ms, `rolledBackAt` null unless reverted |
| `POST /deploys/:id/rollback` | `{ok, message}` |
| `POST /services/:service/restart` | `{ok, message}` |
| `POST /status` with `{status, message}` | `{ok, message}` |

A configured `token` is sent as `Authorization: Bearer …`. Actions have a 30-second timeout; failures are recorded on the incident timeline as `ok: false`, never thrown. `diff` is free text the agents read to connect a change to the symptoms, so include what changed (`DB_POOL_MAX: 50 → 5`). Every rollback, restart and status post still waits for a human to approve it in Waggle.

### The demo stack

[demo/stack](demo/stack) is a small shop that genuinely breaks: checkout calls payments, payments holds a real Postgres connection pool sized by its deployed config, and a load generator sends 40 requests per second. Prometheus scrapes every service, logs go to Loki, and a deployer ships versioned config changes. A rollback really restores the old values; a restart really restarts the container, and only helps briefly because the bad config persists.

```bash
docker compose -f demo/stack/docker-compose.yml up -d --build   # or docker-compose
WAGGLE_CONFIG=config/stack.yaml npm run dev
node demo/stack/chaos.mjs bad-pool      # ships a harmless change, then the bad one
node demo/stack/chaos.mjs reset         # back to the seeded config
docker compose -f demo/stack/docker-compose.yml down             # stop it (add -v to drop deploy history)
```

Then open the UI: about 15 seconds after the bad deploy the Watcher opens an incident, and approving the rollback brings checkout back within a minute. Requires Docker with Compose. If `docker compose` isn't found, use the standalone `docker-compose` binary; the drill script tries both.

| Service | Port (localhost only) | Role |
|---|---|---|
| `checkout` | 8080 | Takes orders, calls payments with a deployed timeout |
| `payments` | (internal) | Charges through a Postgres pool (each charge holds a connection for ~300 ms) |
| `postgres`, `loadgen` | (internal) | The database, and steady traffic at `LOADGEN_RPS` (default 40) |
| `deployer` | 8790 | The contract above, plus `GET /config/:service` (services hot-reload it every 2 s), `POST /deploys` to ship, `POST /admin/reset`; history in a named volume |
| `prometheus` | 9090 | Scrapes the services every 5 s |
| `loki` | 3100 | Receives the services' logs |

Prometheus and Loki keep no volumes, so recreating them wipes metric and log history.

| Scenario | The bad change | What a correct diagnosis finds |
|---|---|---|
| `bad-pool` | payments `DB_POOL_MAX` 50 → 5, after a harmless checkout change | pool pinned at 5/5 with requests queued; `timeout acquiring connection` in payments logs |
| `slow-timeout` | checkout `PAYMENTS_TIMEOUT_MS` 2000 → 200, after a harmless payments change | payments healthy at ~300 ms; checkout timing out after 200 ms |

### End-to-end drills and the scorecard

`node scripts/drill.mjs bad-pool` runs the whole thing unattended: it starts its own Waggle server against the stack, ships the bad deploy, and plays the operator with a fixed policy (approve a rollback of the deploy that actually broke production, deny any other rollback or restart, approve status posts). It grades from ground truth (the deploy the chaos script shipped and the error rate read straight from Prometheus), never from Waggle's own account, and checks that the incident is detected, the right deploy is identified, production recovers, a finding records the real evidence and the postmortem names the deploy.

```bash
node scripts/drill.mjs bad-pool                          # one drill; exits 0 on pass
node scripts/drill.mjs slow-timeout --fresh --out r.json # clean metric/log history first, save the report
node scripts/eval.mjs --runs 3                           # every scenario, 3 runs each
node scripts/eval.mjs --runs 5 --scenarios bad-pool --minutes 15
WAGGLE_MODEL=claude-opus-5-5 node scripts/eval.mjs --runs 3   # compare models
```

A drill **passes** when production recovers, the first rollback anyone asked for targeted the bad deploy, and no wrong rollback was requested. The report also records detection time, time to the first rollback request and to recovery, restarts requested, whether a finding cites the scenario's real evidence (e.g. `DB_POOL_MAX` or `timeout acquiring connection` for `bad-pool`), whether the postmortem names the deploy, every operator decision, all findings and the estimated cost. Each drill uses its own data directory, so its cost is exactly that drill's; the directory is deleted on a pass (set `KEEP_DRILL_DATA=1` to keep it) and kept on a failure.

The scorecard (`scripts/eval.mjs`) always starts each run from a reset deployer and fresh Prometheus and Loki, so no run can see another's outage. It writes every report to `eval/results/<timestamp>.json` and prints a Markdown table. Every run makes real model calls.

### Results

One run per scenario on the demo stack, December 2026 ([raw results](eval/results/)). Costs are the SDK's usage estimates; on a Claude Code login they count against plan limits rather than being billed.

| Scenario | Models | Detected | Rollback requested | Recovered | Wrong rollbacks / restarts | Evidence recorded | Postmortem names deploy | Est. cost |
|---|---|---|---|---|---|---|---|---|
| `bad-pool` | Opus investigators | 16 s | 37 s, correct deploy | 74 s | 0 / 0 | yes | yes | $2.93 |
| `slow-timeout` | Opus investigators | 16 s | 40 s, correct deploy | 78 s | 0 / 0 | yes | yes | $1.34 |
| `bad-pool` | Haiku everywhere | 16 s | 35 s, correct deploy | 73 s | 0 / 0 | yes | yes | $0.10 |
| `slow-timeout` | Haiku everywhere | 11 s | 30 s, correct deploy | 66 s | 0 / 0 | yes | yes | $0.05 |

Times are measured from the bad deploy. Read these as "the loop works end to end", not as diagnostic accuracy: there is one run each, and in both scenarios the decoy deploy lands *before* the bad one, so blaming the most recent deploy is enough. Harder scenarios (a decoy after the bad deploy; an outage no deploy caused) are next.

## How the router decides

```
command bar → router: N parallel votes → act / ask / ignore → agent inbox
```

- **Vote agreement, not probability of correctness.** Five samples come from the same model and can share the same mistakes. By default at least 3 of 5 must agree on target, intent and incident action to apply a command; ignoring chatter requires 4 of 5. Missing responses still count in the denominator. Unclear targets ask for clarification even if votes agree, and the next message is treated as the answer. (The API field is still named `confidence`; its value is the share of votes agreeing.)
- **Intents:** `assign` (new work), `stop`, `correct` (injected into the running turn), `approve`, `rule` (a standing rule for every agent, saved in `data/rules.json`), `incident` (declare, update or stand down), `report` ("logs, what are you seeing?", answered from the agents' recent activity without interrupting them) and `chatter` (ignored).
- **Preview:** when you pause typing, one quick vote shows where the instruction will go. Enter runs the full decision.
- **Scope:** with a task selected, instructions address that task's agents; standing rules stay global.

## The Watcher

Every 5 seconds the Watcher checks the health signal: the checkout error rate in the simulator, or the `health` metric and threshold from your `waggle.yaml`. When it stays above the threshold (5% by default) for two checks:

1. **Declare.** It opens an incident, starts the four investigators and announces what it saw: "Heads up: checkout errors jumped to 26% at 17:43, 10 seconds after deploy 104 to payments by sam." The incident page opens on its own; other tasks keep running.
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

Set `JAMIE_API_KEY` (Jamie → Settings → Developers) to search real past calls and attach the review call to the postmortem. Without it, the simulator's search returns two clearly labeled sample incidents; on a real system (`WAGGLE_CONFIG`) it reports that no incident history is configured, because the samples describe the simulator's outage and would hand the agents its answer. The `meeting.completed` webhook posts to `/webhooks/jamie` with `x-jamie-api-key` matching `JAMIE_WEBHOOK_KEY`; it needs a public HTTPS URL, such as a tunnel.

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
  Source[ProductionSource: simulator, or composed from waggle.yaml] --> Watch[Watcher: sustained threshold checks]
  Prom[Prometheus] --> Source
  Loki[Loki] --> Source
  Deployer[Deployer HTTP contract] <--> Source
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
- `server/production/`: the `ProductionSource` interface, the simulator, and the real backends: `prometheus.ts`, `loki.ts`, `deployer.ts`, composed by `composed.ts` from the `waggle.yaml` schema in `config.ts`.
- `server/models.ts`: which model each role uses.
- `server/watch/`: detection and briefings.
- `server/types.ts` and `server/protocol.ts`: shared messages and their runtime validation.
- `web/`: React, Vite, Zustand (`web/lib/store.ts` consumes server events).
- `config/`: `waggle.yaml` examples (`stack.yaml` for the demo stack, `simulator.yaml`).
- `demo/stack/`: the breakable demo shop, its Compose file and `chaos.mjs`.
- `scripts/drill.mjs`, `scripts/eval.mjs`: the end-to-end drill and the scorecard; results in `eval/results/`.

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

## Configuration

All optional; copy `.env.example` to `.env`.

| Variable | Default | Effect |
|---|---|---|
| `ANTHROPIC_API_KEY` | unset | Used for every model call when set; otherwise your Claude Code login and `ant auth login` profile |
| `WAGGLE_CONFIG` | unset (simulator) | Path to a `waggle.yaml` describing a real production |
| `WAGGLE_MODEL` | `claude-haiku-5-5` | Model for every role |
| `AGENT_MODEL`, `ROUTER_MODEL`, `REVIEW_MODEL`, `POSTMORTEM_MODEL`, `PLANNER_MODEL`, `TITLE_MODEL` | `WAGGLE_MODEL` | Override one role: investigators and Labs agents, routing votes and reports, evidence review, postmortem, Labs planning, task titles |
| `ROUTER_VOTES` | `5` | Router samples per instruction |
| `PORT` | `8787` | Server port (`0` picks a free one) |
| `WAGGLE_DATA_DIR`, `WAGGLE_WORK_DIR` | `data/`, the repo root | Where state lives, and the base under which agent workspaces (`.runs/`) are created |
| `WAGGLE_UI_ORIGINS` | Vite dev origin | Extra allowed UI origins, comma-separated |
| `JAMIE_API_KEY`, `JAMIE_WEBHOOK_KEY` | unset | Real past-incident search and call notes; webhook auth |
| `WAGGLE_SERVER_PORT` | `8787` | Which server port the Vite dev UI proxies to, to run a second checkout alongside the first (`PORT=8797 WAGGLE_SERVER_PORT=8797 …`, then `vite --port 5183`, adding that origin to `WAGGLE_UI_ORIGINS`) |
| `PROMETHEUS_URL`, `DEPLOYER_URL`, `LOKI_URL` | `127.0.0.1` demo ports | Only for `scripts/drill.mjs`, when the stack runs elsewhere |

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
node scripts/drill.mjs bad-pool                   # full drill against the demo stack (model calls)
node scripts/eval.mjs --runs 3                    # the scorecard (model calls)
```

CI (`.github/workflows/ci.yml`) runs the typecheck, tests and web build on every pull request, validates `config/stack.yaml` against the adapters, and syntax-checks the demo stack and drill scripts. Drills aren't in CI: they need Docker and make model calls.

## Limitations

- **Diagnosis is measured on easy cases only.** Two demo-stack scenarios, one run each, both solvable by blaming the latest deploy. Treat the results as proof the loop works, not as an accuracy figure.
- **Backends:** Prometheus, Loki and the four-endpoint deployer contract. No Datadog, CloudWatch, Kubernetes or PagerDuty adapters yet, and no inbound alert webhooks: the Watcher polls one health signal.
- **Status posts aren't graded.** Comms has once told customers something the evidence hadn't established; you approve every post, so read them.
- **Model errors remain possible** despite valid citations and vote agreement, and Haiku as the default is backed by two runs so far.
- **No resume:** incidents persist across restarts, but investigators and orchestration do not.

## License

[MIT](LICENSE).
