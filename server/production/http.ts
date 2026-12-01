// One HTTP call to a backend, with a timeout and an error message an agent
// (or the operator) can act on: which backend, which endpoint, what failed.

export interface FetchOptions {
  method?: "GET" | "POST";
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export async function fetchJson(backend: string, url: URL, opts: FetchOptions = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? "GET",
      headers: { accept: "application/json", ...(opts.body === undefined ? {} : { "content-type": "application/json" }), ...opts.headers },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
    });
  } catch (err) {
    const reason = (err as Error).name === "TimeoutError" ? "timed out" : ((err as Error & { cause?: Error }).cause?.message ?? (err as Error).message);
    throw new Error(`${backend} at ${url.origin} is unreachable (${reason}).`);
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`${backend} ${url.pathname} returned ${res.status}: ${text.slice(0, 200) || res.statusText}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${backend} ${url.pathname} returned invalid JSON.`);
  }
}

// Replace $service in a query template. Service names come from the config's
// validated list, so they are safe inside a quoted label value.
export function withService(template: string, service: string): string {
  return template.replaceAll("$service", service);
}
