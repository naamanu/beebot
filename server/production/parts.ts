// The pieces a real production setup is made of. Teams mix tools (Prometheus
// for metrics, Loki for logs, a deploy system, a status page), so each piece
// is its own small interface and ComposedSource assembles them into the one
// ProductionSource the rest of Waggle uses.

import type { ActionResult, Deploy, MetricInfo, Point } from "./source.ts";

export interface MetricsBackend {
  readonly metrics: readonly MetricInfo[];
  series(service: string, metric: string, windowMinutes: number, now: number): Promise<Point[]>;
}

export interface LogsBackend {
  // Newest last, formatted "<ISO time> <line>", at most `limit` lines.
  logs(service: string, sinceMinutes: number, contains: string | undefined, now: number, limit: number): Promise<string[]>;
}

export interface DeployBackend {
  deploys(now: number): Promise<Deploy[]>;
  rollback(deployId: string): Promise<ActionResult>;
}

export interface ServiceControl {
  restart(service: string): Promise<ActionResult>;
}

export interface StatusPage {
  postStatus(status: string, message: string): Promise<ActionResult>;
}

// Shared by every log backend so agents see the same shape everywhere.
export function formatLogLines(entries: { t: number; line: string }[], contains: string | undefined, limit: number): string[] {
  const needle = contains?.toLowerCase();
  return entries
    .filter((e) => !needle || e.line.toLowerCase().includes(needle))
    .sort((a, b) => a.t - b.t)
    .slice(-limit)
    .map((e) => `${new Date(e.t).toISOString()} ${e.line}`);
}
