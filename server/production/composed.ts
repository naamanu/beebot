import type { DeployBackend, LogsBackend, MetricsBackend, ServiceControl, StatusPage } from "./parts.ts";
import type { ActionResult, Deploy, HealthSignal, MetricInfo, Point, ProductionSource, StatusPost } from "./source.ts";

export interface ComposedParts {
  id: string;
  label: string;
  services: readonly string[];
  health: HealthSignal;
  metrics: MetricsBackend;
  logs?: LogsBackend;
  deploys?: DeployBackend;
  control?: ServiceControl;
  status?: StatusPage;
}

const LOG_LIMIT = 80;

// A ProductionSource assembled from independent backends. Missing reads fail
// with a clear message the agents can act on; missing actions report that
// they are not configured instead of pretending to succeed.
export class ComposedSource implements ProductionSource {
  readonly id: string;
  readonly label: string;
  readonly simulated = false;
  readonly health: HealthSignal;
  readonly metrics: readonly MetricInfo[];

  constructor(private readonly parts: ComposedParts) {
    this.id = parts.id;
    this.label = parts.label;
    this.health = parts.health;
    this.metrics = parts.metrics.metrics;
    if (!parts.services.includes(parts.health.service)) throw new Error(`Health signal service "${parts.health.service}" is not in services (${parts.services.join(", ")}).`);
    if (!this.metrics.some((m) => m.name === parts.health.metric)) throw new Error(`Health signal metric "${parts.health.metric}" is not a configured metric.`);
  }

  async services(): Promise<string[]> {
    return [...this.parts.services];
  }

  series(service: string, metric: string, windowMinutes: number, now = Date.now()): Promise<Point[]> {
    return this.parts.metrics.series(service, metric, windowMinutes, now);
  }

  async logs(service: string, sinceMinutes: number, contains?: string, now = Date.now()): Promise<string[]> {
    if (!this.parts.logs) throw new Error(`Logs are not configured for ${this.label}.`);
    return this.parts.logs.logs(service, sinceMinutes, contains, now, LOG_LIMIT);
  }

  async deploys(now = Date.now()): Promise<Deploy[]> {
    if (!this.parts.deploys) return [];
    return (await this.parts.deploys.deploys(now)).filter((d) => d.at <= now);
  }

  async rollback(deployId: string): Promise<ActionResult> {
    if (!this.parts.deploys) return { ok: false, message: `Rollbacks are not configured for ${this.label}.` };
    return this.parts.deploys.rollback(deployId);
  }

  async restart(service: string): Promise<ActionResult> {
    if (!this.parts.control) return { ok: false, message: `Restarts are not configured for ${this.label}.` };
    return this.parts.control.restart(service);
  }

  async postStatus(status: string, message: string): Promise<ActionResult> {
    if (!this.parts.status) return { ok: false, message: `No status page is configured for ${this.label}.` };
    return this.parts.status.postStatus(status, message);
  }
}

// A status page that only records posts. Useful for local stacks and demos:
// the post is kept and shown on the timeline, and the message says so.
export class RecordedStatusPage implements StatusPage {
  readonly posts: StatusPost[] = [];
  async postStatus(status: string, message: string): Promise<ActionResult> {
    this.posts.push({ at: Date.now(), status, message });
    return { ok: true, message: `Recorded status "${status}" locally (no public status page is configured).` };
  }
}
