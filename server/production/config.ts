import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { ComposedSource, RecordedStatusPage } from "./composed.ts";
import { HttpDeployer } from "./deployer.ts";
import { LokiLogs } from "./loki.ts";
import { PrometheusMetrics } from "./prometheus.ts";
import { SimulatorSource } from "./simulator.ts";
import type { ProductionSource } from "./source.ts";

// waggle.yaml: which production Waggle watches, and which backend serves
// each part of it. See config/*.yaml for examples.

const name = z.string().regex(/^[A-Za-z0-9][\w.-]*$/, "use letters, digits, '.', '_' or '-'");
const url = z.string().url();

const composedSchema = z.object({
  name: z.string().min(1),
  services: z.array(name).min(1),
  health: z.object({
    service: name,
    metric: name,
    label: z.string().min(1), // shown to the operator: "checkout errors"
    threshold: z.number().positive(), // breach above this value, in the metric's unit
  }),
  metrics: z.object({
    prometheus: z.object({
      url,
      queries: z.record(name, z.object({ description: z.string().min(1), query: z.string().includes("$service", { message: "must use $service" }) })),
    }),
  }),
  logs: z.object({ loki: z.object({ url, selector: z.string().includes("$service", { message: "must use $service" }) }) }).optional(),
  deployer: z.object({ url, token: z.string().optional() }).optional(),
  // Where status updates go: the deployer's /status endpoint, or recorded locally.
  status: z.enum(["deployer", "recorded"]).default("recorded"),
}).strict();

const simulatorSchema = z.object({ simulator: z.literal(true) }).strict();

export const configSchema = z.union([simulatorSchema, composedSchema]);
export type WaggleConfig = z.infer<typeof configSchema>;

// ${VAR} in any string value comes from the environment, so secrets stay out
// of the file. A missing variable is an error, not an empty string.
function interpolate(value: unknown, env: NodeJS.ProcessEnv, path: string): unknown {
  if (typeof value === "string") {
    return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_, key: string) => {
      const v = env[key];
      if (v === undefined) throw new Error(`${path}: environment variable ${key} is not set.`);
      return v;
    });
  }
  if (Array.isArray(value)) return value.map((v, i) => interpolate(v, env, `${path}[${i}]`));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, env, `${path}.${k}`)]));
  return value;
}

export function parseConfig(text: string, env: NodeJS.ProcessEnv = process.env, file = "waggle.yaml"): WaggleConfig {
  const raw = interpolate(parse(text), env, file);
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid ${file}:\n${issues}`);
  }
  return parsed.data;
}

export function sourceFromConfig(config: WaggleConfig): ProductionSource {
  if ("simulator" in config) return new SimulatorSource();
  const queries = config.metrics.prometheus.queries;
  const deployer = config.deployer ? new HttpDeployer(config.deployer.url, config.deployer.token) : undefined;
  if (config.status === "deployer" && !deployer) throw new Error(`status: deployer needs a deployer section.`);
  return new ComposedSource({
    id: `config:${config.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    label: config.name,
    services: config.services,
    health: { service: config.health.service, metric: config.health.metric, label: config.health.label, thresholdPct: config.health.threshold },
    metrics: new PrometheusMetrics(config.metrics.prometheus.url, queries),
    logs: config.logs ? new LokiLogs(config.logs.loki.url, config.logs.loki.selector) : undefined,
    deploys: deployer,
    control: deployer,
    status: config.status === "deployer" ? deployer : new RecordedStatusPage(),
  });
}

export function loadConfig(path: string, env: NodeJS.ProcessEnv = process.env): WaggleConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`Cannot read WAGGLE_CONFIG ${path}: ${(err as Error).message}`);
  }
  return parseConfig(text, env, path);
}
