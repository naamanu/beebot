import { z } from "zod";
import { fetchJson, withService } from "./http.ts";
import type { MetricsBackend } from "./parts.ts";
import type { MetricInfo, Point } from "./source.ts";

export interface PromMetric {
  description: string;
  query: string; // PromQL with $service, returning one series
}

const rangeResponse = z.object({
  status: z.literal("success"),
  data: z.object({
    resultType: z.literal("matrix"),
    result: z.array(z.object({ metric: z.record(z.string(), z.string()), values: z.array(z.tuple([z.number(), z.string()])) })),
  }),
});

// Metrics from Prometheus' range-query API. Each configured metric is a
// PromQL template; a query that returns several series is summed per
// timestamp, so a template can omit sum() without double counting.
export class PrometheusMetrics implements MetricsBackend {
  readonly metrics: readonly MetricInfo[];

  constructor(private readonly url: string, private readonly queries: Record<string, PromMetric>) {
    this.metrics = Object.entries(queries).map(([name, q]) => ({ name, description: q.description }));
  }

  async series(service: string, metric: string, windowMinutes: number, now: number): Promise<Point[]> {
    const q = this.queries[metric];
    if (!q) throw new Error(`Unknown metric "${metric}".`);
    const end = now / 1000;
    const start = end - windowMinutes * 60;
    const step = Math.max(5, Math.round((windowMinutes * 60) / 120));
    const url = new URL("/api/v1/query_range", this.url);
    url.search = new URLSearchParams({ query: withService(q.query, service), start: String(start), end: String(end), step: String(step) }).toString();
    const body = rangeResponse.parse(await fetchJson("Prometheus", url));
    const sums = new Map<number, number>();
    for (const series of body.data.result) {
      for (const [t, raw] of series.values) {
        const v = Number(raw);
        if (Number.isFinite(v)) sums.set(t, (sums.get(t) ?? 0) + v);
      }
    }
    return [...sums].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t: Math.round(t * 1000), v }));
  }
}
