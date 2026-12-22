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

// Warmup route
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
const pct = (arr: number[], p: number) => Math.round(arr[Math.min(arr.length - 1, Math.floor(p * arr.length))]! * 10) / 10;

// Stream hesitation guard benchmark
const guard = baro.watch({ maxThinkingTokens: 2048 });
const streamChunk = "Wait, actually let me rethink step 3 and verify the boundary condition before committing. ";
for (let i = 0; i < 500; i++) {
  guard.reset();
  guard.push(streamChunk, 128);
}

const streamTimesUs: number[] = new Array(ITERATIONS);
const streamStart = performance.now();
for (let i = 0; i < ITERATIONS; i++) {
  guard.reset();
  const t0 = performance.now();
  guard.push(streamChunk, 128);
  streamTimesUs[i] = (performance.now() - t0) * 1000;
}
const streamTotalMs = performance.now() - streamStart;
streamTimesUs.sort((a, b) => a - b);

const result = {
  iterations: ITERATIONS,
  p50Us: pct(timesUs, 0.5),
  p95Us: pct(timesUs, 0.95),
  p99Us: pct(timesUs, 0.99),
  totalMs: Math.round(totalMs * 10) / 10,
  decisionsPerSec: Math.round((ITERATIONS / totalMs) * 1000),
  streamP50Us: pct(streamTimesUs, 0.5),
  streamP95Us: pct(streamTimesUs, 0.95),
  streamP99Us: pct(streamTimesUs, 0.99),
  streamChecksPerSec: Math.round((ITERATIONS / streamTotalMs) * 1000),
  nodeVersion: process.version,
  ranAt: new Date().toISOString(),
};

console.table([result]);
writeFileSync("result.json", `${JSON.stringify(result, null, 2)}\n`);

if (result.p95Us >= 200 || result.streamP95Us >= 200) {
  console.error(`BENCH GATE FAILED: route p95 ${result.p95Us} us, stream p95 ${result.streamP95Us} us`);
  process.exit(1);
}
console.log("BENCH GATE PASSED");
