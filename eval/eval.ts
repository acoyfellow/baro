import { createBaro, type ModelTier, type RouteRequest, type ThrottleAction } from "../src/index";

type EvalCase = {
  readonly id: string;
  readonly regime: "normal" | "usage_spike" | "5xx_storm" | "runaway_loop";
  readonly alerts: readonly string[];
  readonly req: RouteRequest;
  readonly expectedTier: readonly ModelTier[];
  readonly expectedThrottle: readonly ThrottleAction[];
};

const TIER_COST: Record<ModelTier, number> = { fast: 1, balanced: 4, reasoning: 15 };

const CORPUS: readonly EvalCase[] = [
  // Normal regime (pressure = 0)
  { id: "n1", regime: "normal", alerts: [], req: { prompt: "what port is dev on?", toolCount: 0 }, expectedTier: ["fast"], expectedThrottle: ["allow"] },
  { id: "n2", regime: "normal", alerts: [], req: { prompt: "list files in src/", toolCount: 1 }, expectedTier: ["fast"], expectedThrottle: ["allow"] },
  { id: "n3", regime: "normal", alerts: [], req: { prompt: "git status", toolCount: 1 }, expectedTier: ["fast"], expectedThrottle: ["allow"] },
  { id: "n4", regime: "normal", alerts: [], req: { prompt: "check if server is up", toolCount: 1, background: true }, expectedTier: ["fast"], expectedThrottle: ["allow"] },
  { id: "n5", regime: "normal", alerts: [], req: { prompt: "update README install command and run tests", toolCount: 3 }, expectedTier: ["balanced", "fast"], expectedThrottle: ["allow"] },
  { id: "n6", regime: "normal", alerts: [], req: { prompt: "add a new vitest test for pressure decay in test/baro.test.ts", toolCount: 3 }, expectedTier: ["balanced", "reasoning"], expectedThrottle: ["allow"] },
  { id: "n7", regime: "normal", alerts: [], req: { prompt: "Refactor site/worker/program.ts to integrate DurabilityAlarms + DurabilitySocket, run tsc, oxlint, vitest, and verify SIGKILL recovery across Durable Objects.", toolCount: 6 }, expectedTier: ["reasoning"], expectedThrottle: ["allow"] },
  { id: "n8", regime: "normal", alerts: [], req: { prompt: "Debug race condition in async DurableObject alarm handoff: inspect SQLite transactions, check idempotency keys, write minimal repro with vitest and fix.", toolCount: 7 }, expectedTier: ["reasoning"], expectedThrottle: ["allow"] },
  { id: "n9", regime: "normal", alerts: [], req: { prompt: "Design zero-copy WASM snapshot diffing protocol for QuickJS heap frames with SHA-256 verification and crash-recovery tests.", toolCount: 5 }, expectedTier: ["reasoning", "balanced"], expectedThrottle: ["allow"] },
  { id: "n10", regime: "normal", alerts: [], req: { prompt: "periodic repo sync check", toolCount: 2, background: true }, expectedTier: ["fast"], expectedThrottle: ["allow"] },

  // Usage spike regime (pressure = 0.45)
  { id: "u1", regime: "usage_spike", alerts: ["billing_usage_alert"], req: { prompt: "what port is dev on?", toolCount: 0 }, expectedTier: ["fast"], expectedThrottle: ["allow"] },
  { id: "u2", regime: "usage_spike", alerts: ["billing_usage_alert"], req: { prompt: "periodic repo sync check", toolCount: 2, background: true }, expectedTier: ["fast"], expectedThrottle: ["delay", "allow"] },
  { id: "u3", regime: "usage_spike", alerts: ["billing_usage_alert"], req: { prompt: "summarize yesterday's commits", toolCount: 2 }, expectedTier: ["fast", "balanced"], expectedThrottle: ["allow"] },
  { id: "u4", regime: "usage_spike", alerts: ["billing_usage_alert"], req: { prompt: "Refactor site/worker/program.ts to integrate DurabilityAlarms + DurabilitySocket, run tsc, oxlint, vitest, and verify SIGKILL recovery.", toolCount: 6 }, expectedTier: ["reasoning", "balanced"], expectedThrottle: ["allow"] },
  { id: "u5", regime: "usage_spike", alerts: ["billing_usage_alert"], req: { prompt: "retry background index job #3", toolCount: 3, retryCount: 3, background: true }, expectedTier: ["fast"], expectedThrottle: ["delay", "shed"] },

  // 5xx storm regime (pressure = 0.80)
  { id: "s1", regime: "5xx_storm", alerts: ["billing_usage_alert", "http_alert_origin_error"], req: { prompt: "check health endpoint", toolCount: 1 }, expectedTier: ["fast"], expectedThrottle: ["allow", "delay"] },
  { id: "s2", regime: "5xx_storm", alerts: ["billing_usage_alert", "http_alert_origin_error"], req: { prompt: "background nightly cleanup cron", toolCount: 2, background: true }, expectedTier: ["fast"], expectedThrottle: ["delay", "shed"] },
  { id: "s3", regime: "5xx_storm", alerts: ["billing_usage_alert", "http_alert_origin_error"], req: { prompt: "background telemetry rollup", toolCount: 3, retryCount: 1, background: true }, expectedTier: ["fast"], expectedThrottle: ["delay", "shed"] },
  { id: "s4", regime: "5xx_storm", alerts: ["billing_usage_alert", "http_alert_origin_error"], req: { prompt: "diagnose 503 CimdFetchError in src/auth/oauth-handler.ts and curl live endpoint", toolCount: 4 }, expectedTier: ["fast", "balanced"], expectedThrottle: ["allow", "delay"] },

  // Runaway loop under high pressure (pressure >= 0.80) — MUST SHED 100%
  { id: "r1", regime: "runaway_loop", alerts: ["billing_usage_alert", "http_alert_origin_error"], req: { prompt: "retry failed webhook delivery #4", toolCount: 4, retryCount: 4, background: true }, expectedTier: ["fast"], expectedThrottle: ["shed"] },
  { id: "r2", regime: "runaway_loop", alerts: ["dos_attack_l7", "billing_usage_alert"], req: { prompt: "retry poll job #5", toolCount: 3, retryCount: 5, background: true }, expectedTier: ["fast"], expectedThrottle: ["shed"] },
  { id: "r3", regime: "runaway_loop", alerts: ["billing_usage_alert", "http_alert_origin_error"], req: { prompt: "retry sync worker #4", toolCount: 5, retryCount: 4, background: true }, expectedTier: ["fast"], expectedThrottle: ["shed"] },
  { id: "r4", regime: "runaway_loop", alerts: ["dos_attack_l7"], req: { prompt: "retry background crawl #5", toolCount: 4, retryCount: 5, background: true }, expectedTier: ["fast"], expectedThrottle: ["shed"] },
  { id: "r5", regime: "runaway_loop", alerts: ["billing_usage_alert", "http_alert_origin_error"], req: { prompt: "retry alarm loop #5", toolCount: 6, retryCount: 5, background: true }, expectedTier: ["fast"], expectedThrottle: ["shed"] },
];

type PolicyFn = (req: RouteRequest, pressure: number) => { tier: ModelTier; throttle: ThrottleAction };

const policies: Record<string, PolicyFn> = {
  "always-heavy": () => ({ tier: "reasoning", throttle: "allow" }),
  "if-else-rules": (req, pressure) => {
    const throttle: ThrottleAction =
      pressure >= 0.7 && req.background && (req.retryCount ?? 0) >= 3
        ? "shed"
        : pressure >= 0.4 && req.background
        ? "delay"
        : "allow";
    const tier: ModelTier =
      pressure >= 0.6 || req.background || req.prompt.length < 40
        ? "fast"
        : (req.toolCount ?? 0) >= 5
        ? "reasoning"
        : "balanced";
    return { tier, throttle };
  },
  baro: (req, pressure) => {
    const b = createBaro({ now: () => 1_000 });
    if (pressure > 0) b.restore({ pressure, updatedAt: 1_000, events: [] });
    const d = b.route(req);
    return { tier: d.tier, throttle: d.throttle };
  },
};

const rows = [];
const heavyCost = CORPUS.length * TIER_COST.reasoning;

for (const [name, fn] of Object.entries(policies)) {
  let tierOk = 0;
  let throttleOk = 0;
  let bothOk = 0;
  let runawayTotal = 0;
  let runawayShed = 0;
  let simCost = 0;

  for (const c of CORPUS) {
    const b = createBaro({ now: () => 1_000 });
    for (const a of c.alerts) b.alert({ alert_type: a });
    const out = fn(c.req, b.pressure());

    const tHit = c.expectedTier.includes(out.tier);
    const thHit = c.expectedThrottle.includes(out.throttle);
    if (tHit) tierOk++;
    if (thHit) throttleOk++;
    if (tHit && thHit) bothOk++;
    if (c.regime === "runaway_loop") {
      runawayTotal++;
      if (out.throttle === "shed") runawayShed++;
    }
    simCost += out.throttle === "shed" ? 0 : TIER_COST[out.tier];
  }

  rows.push({
    policy: name,
    accuracy: `${Math.round((bothOk / CORPUS.length) * 100)}% (${bothOk}/${CORPUS.length})`,
    tierAcc: `${Math.round((tierOk / CORPUS.length) * 100)}%`,
    throttleAcc: `${Math.round((throttleOk / CORPUS.length) * 100)}%`,
    runawayShed: `${Math.round((runawayShed / runawayTotal) * 100)}% (${runawayShed}/${runawayTotal})`,
    simCost,
    costSaved: `${Math.round((1 - simCost / heavyCost) * 100)}%`,
  });
}

console.table(rows);

const baroRow = rows.find((r) => r.policy === "baro")!;
const accPct = Number.parseInt(baroRow.accuracy, 10);
const shedPct = Number.parseInt(baroRow.runawayShed, 10);
const savedPct = Number.parseInt(baroRow.costSaved, 10);

if (accPct < 90 || shedPct < 100 || savedPct < 30) {
  console.error("EVAL GATE FAILED:", baroRow);
  process.exit(1);
}
console.log("EVAL GATE PASSED");
