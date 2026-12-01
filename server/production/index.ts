import { loadConfig, sourceFromConfig } from "./config.ts";
import { SimulatorSource } from "./simulator.ts";
import type { ProductionSource } from "./source.ts";

export type { ProductionSource } from "./source.ts";

// WAGGLE_CONFIG points at a waggle.yaml describing a real production (see
// config/). Without it, Waggle runs against the Shopfront simulator.
export function createProductionSource(env: NodeJS.ProcessEnv = process.env): ProductionSource {
  if (env.PRODUCTION_SOURCE && env.PRODUCTION_SOURCE !== "simulator") {
    throw new Error(`PRODUCTION_SOURCE is replaced by WAGGLE_CONFIG. Point WAGGLE_CONFIG at a waggle.yaml (see config/).`);
  }
  const path = env.WAGGLE_CONFIG;
  return path ? sourceFromConfig(loadConfig(path, env)) : new SimulatorSource();
}
