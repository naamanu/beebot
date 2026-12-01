import { z } from "zod";
import { fetchJson, withService } from "./http.ts";
import { formatLogLines, type LogsBackend } from "./parts.ts";

const rangeResponse = z.object({
  status: z.literal("success"),
  data: z.object({
    resultType: z.literal("streams"),
    result: z.array(z.object({ stream: z.record(z.string(), z.string()), values: z.array(z.tuple([z.string(), z.string()])) })),
  }),
});

// How many lines to fetch before filtering. Text filtering happens here,
// not in LogQL, so agent-supplied text never becomes query syntax.
const FETCH_LIMIT = 1000;

// Logs from Loki's range-query API. The selector is a LogQL stream selector
// with $service, e.g. {service="$service"}.
export class LokiLogs implements LogsBackend {
  constructor(private readonly url: string, private readonly selector: string) {}

  async logs(service: string, sinceMinutes: number, contains: string | undefined, now: number, limit: number): Promise<string[]> {
    const url = new URL("/loki/api/v1/query_range", this.url);
    const endNs = BigInt(Math.round(now)) * 1_000_000n;
    const startNs = endNs - BigInt(Math.round(sinceMinutes * 60_000)) * 1_000_000n;
    url.search = new URLSearchParams({
      query: withService(this.selector, service),
      start: String(startNs),
      end: String(endNs),
      limit: String(FETCH_LIMIT),
      direction: "backward",
    }).toString();
    const body = rangeResponse.parse(await fetchJson("Loki", url));
    const entries = body.data.result.flatMap((s) => s.values.map(([ns, line]) => ({ t: Number(BigInt(ns) / 1_000_000n), line })));
    return formatLogLines(entries, contains, limit);
  }
}
