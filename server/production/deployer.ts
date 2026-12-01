import { z } from "zod";
import { fetchJson } from "./http.ts";
import type { DeployBackend, ServiceControl, StatusPage } from "./parts.ts";
import type { ActionResult, Deploy } from "./source.ts";

// A small HTTP contract any deploy system can implement (a CI wrapper, an
// internal deploy tool, the demo stack's deployer):
//
//   GET  /deploys                       → Deploy[]
//   POST /deploys/:id/rollback          → { ok, message }
//   POST /services/:service/restart     → { ok, message }
//   POST /status { status, message }    → { ok, message }
//
// Times are epoch milliseconds. An optional bearer token is sent on every call.

const deploy = z.object({
  id: z.string().min(1),
  service: z.string().min(1),
  author: z.string(),
  at: z.number(),
  message: z.string(),
  diff: z.string(),
  rolledBackAt: z.number().nullable(),
});
const result = z.object({ ok: z.boolean(), message: z.string() });

export class HttpDeployer implements DeployBackend, ServiceControl, StatusPage {
  private readonly headers: Record<string, string>;

  constructor(private readonly url: string, token?: string) {
    this.headers = token ? { authorization: `Bearer ${token}` } : {};
  }

  async deploys(): Promise<Deploy[]> {
    return z.array(deploy).parse(await fetchJson("Deployer", new URL("/deploys", this.url), { headers: this.headers }));
  }

  async rollback(deployId: string): Promise<ActionResult> {
    return this.action(`/deploys/${encodeURIComponent(deployId)}/rollback`);
  }

  async restart(service: string): Promise<ActionResult> {
    return this.action(`/services/${encodeURIComponent(service)}/restart`);
  }

  async postStatus(status: string, message: string): Promise<ActionResult> {
    return this.action("/status", { status, message });
  }

  // Actions report failure as a result rather than throwing, so the incident
  // timeline records what happened either way.
  private async action(path: string, body: unknown = {}): Promise<ActionResult> {
    try {
      return result.parse(await fetchJson("Deployer", new URL(path, this.url), { method: "POST", body, headers: this.headers, timeoutMs: 30_000 }));
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }
}
