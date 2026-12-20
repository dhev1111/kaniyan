/**
 * M12.1 — Evolution/evidence foundation barrel.
 *
 * Public surface only. M12 exposes contracts, limits, canonical hashing, scope
 * validation and strict validators. It deliberately exposes no activation,
 * permitting, live-store or approval-authority API. M11 remains the sole
 * authority for all privileged mutation.
 */

export * from "./types";
export * from "./limits";
export * from "./serialization";
export * from "./scope";
export * from "./validation";
export * from "./storage/snapshot";
export * from "./storage/durable-store";
export * from "./experience/validation";
export * from "./experience/store";
export * from "./experience/collector";
export * from "./experience/memory-adapter";
export * from "./knowledge/validation";
export * from "./knowledge/store";
export * from "./knowledge/formation";
export * from "./knowledge/memory-adapter";
export * from "./measurement/types";
export * from "./measurement/baseline";
export * from "./measurement/metrics";
export * from "./measurement/regression";
export * from "./measurement/weakness";
export * from "./evolution";
