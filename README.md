# baro

Sub-millisecond edge model routing, in-stream thinking-hesitation guarding, and backpressure throttling driven by handwired neural circuits and Cloudflare Alerts.

Zero runtime dependencies. Works in Cloudflare Workers, Durable Objects, Node, and Bun.

## What it does

- **Pre-call routing circuit (`src/circuit.ts`, 6→6→4 MLP):** deterministic, JSON-serializable weights. Takes `[promptLen, codeDensity, toolCount, retryCount, isBackground, alertPressure]` and outputs:
  - `tier`: `fast` | `balanced` | `reasoning`
  - `throttle`: `allow` | `delay` | `shed`
- **In-stream thinking hesitation & cap-truncation guard (`src/stream.ts`, 6→6→3 MLP):** watches a live reasoning stream chunk-by-chunk under a fixed thinking token budget (e.g. `2048`). Takes `[budgetUsed, hesitationDensity, repetitionRatio, progressDeficit, burnVelocity, alertPressure]` and outputs:
  - `action`: `continue` | `nudge` | `commit` (forces an early answer commit before hesitation loops or circular repetition burn the thinking cap, without falsely cutting productive deep reasoning)
- **Backpressure controller (`src/pressure.ts`):** ingests Cloudflare Alert (ANS) webhook payloads (`billing_usage_alert`, `http_alert_origin_error`, `dos_attack_l7`, etc.) with exponential decay and `snapshot()` / `restore()` for Durable Object SQLite or KV.

## Usage

```ts
import { createBaro } from "@acoyfellow/baro";

const baro = createBaro({ halfLifeMs: 300_000 });

// In your Cloudflare Alert webhook handler:
baro.alert(await request.json());

// 1. Before calling an LLM:
const decision = baro.route({
  prompt,
  toolCount: 4,
  retryCount: 0,
  background: false,
});
// -> { tier: "balanced", throttle: "allow", pressure: 0.45, latencyUs: 1.2, ... }

// 2. While streaming reasoning tokens:
const guard = baro.watch({ maxThinkingTokens: 2048 });
const step = guard.push(chunk, tokenDelta);
// -> { action: "continue" | "nudge" | "commit", truncationRisk: 0.87, ... }
```

## Live telemetry (COSM/2)

```ts
import { emitBaroCosm, emitBaroOsc9999, p50 } from "@acoyfellow/baro";

const state = { ...baro.route(req), model: "@cf/zai-org/glm-5.3-flash", p50Us: p50(latencySamples) };
emitBaroCosm(state); // one-line COSM/2 card, <= 220 bytes
emitBaroOsc9999(state); // same card framed as OSC 9999 for terminals
```

The site Worker serves the card at `GET /api/cosm` (`?format=osc` for the terminal framing). It shows live pressure and the last recorded route. `p50` is baro's own routing latency; it reads `n/a` where the runtime freezes the clock during CPU work, as Cloudflare Workers does.

## Eval & Benchmark (`npm run verify`)

Pre-call routing (`eval/eval.ts`, 24-case synthetic corpus):

| policy | accuracy | runaway shed | sim cost | cost saved |
|---|---:|---:|---:|---:|
| `always-heavy` | 21% (5/24) | 0% (0/5) | 360 | 0% |
| `if-else-rules` | 96% (23/24) | 80% (4/5) | 82 | 77% |
| `baro` | **100% (24/24)** | **100% (5/5)** | **56** | **84%** |

In-stream hesitation guard (`eval/stream-eval.ts`, 23-trace corpus with shuffled-weight placebo control):

| policy | accuracy | loops caught | deep false-cut |
|---|---:|---:|---:|
| `no-guard` | 39% (9/23) | 0% (0/14) | 0% (0/5) |
| `naive-cap-cut` | 48% (11/23) | 50% (7/14) | 100% (5/5) |
| `placebo-shuffled` | 9% (2/23) | 14% (2/14) | 100% (5/5) |
| `baro-stream` | **100% (23/23)** | **100% (14/14)** | **0% (0/5)** |

## Honest limits

- Both eval suites are synthetic corpora, not live production reasoning traces yet.
- Default weights are handwired; next step is fitting `BaroWeights` and `StreamWeights` on real trace logs (`(features, action, outcome)`).

MIT.
