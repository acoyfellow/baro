import { writeFileSync } from "node:fs";
import { createBaro } from "../src/index";

const ITERATIONS = 10_000;
const baro = createBaro();
baro.alert({ alert_type: "billing_usage_alert" });

const sample = {
  prompt: "Refactor site/worker/program.ts to integrate DurabilityAlarms + DurabilitySocket and verify with vitest.",
  toolCount: 4,
  retryCount: 1,
  background: false,
};

// Warmup
for (let i = 0; i < 500; i++) baro.route(sample);

const timesUs: number[] = new Array(ITERATIONS);
const totalStart = performance.now();
for (let i = 0; i < ITERATIONS; i++) {
  const t0 = performance.now();
  baro.route(sample);
  timesUs[i] = (performance.now() - t0) * 1000;
}
const totalMs = performance.now() - totalStart;

timesUs.sort((a, b) => a - b);
const pct = (p: number) => Math.round(timesUs[Math.min(ITERATIONS - 1, Math.floor(p * ITERATIONS))]! * 10) / 10;

const result = {
  iterations: ITERATIONS,
  p50Us: pct(0.5),
  p95Us: pct(0.95),
  p99Us: pct(0.99),
  totalMs: Math.round(totalMs * 10) / 10,
  decisionsPerSec: Math.round((ITERATIONS / totalMs) * 1000),
  nodeVersion: process.version,
  ranAt: new Date().toISOString(),
};

console.table([result]);
writeFileSync("result.json", `${JSON.stringify(result, null, 2)}\n`);

if (result.p95Us >= 200) {
  console.error(`BENCH GATE FAILED: p95 ${result.p95Us} us >= 200 us`);
  process.exit(1);
}
console.log("BENCH GATE PASSED");
