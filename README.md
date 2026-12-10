# baro

Sub-millisecond edge model routing and backpressure throttling driven by a handwired neural circuit and Cloudflare Alerts.

Zero runtime dependencies. Works in Cloudflare Workers, Durable Objects, Node, and Bun.

## What it does

- **Handwired 6→6→4 MLP (`src/circuit.ts`):** deterministic, JSON-serializable weights. Takes `[promptLen, codeDensity, toolCount, retryCount, isBackground, alertPressure]` and outputs:
  - `tier`: `fast` | `balanced` | `reasoning`
  - `throttle`: `allow` | `delay` | `shed`
- **Backpressure controller (`src/pressure.ts`):** ingests Cloudflare Alert (ANS) webhook payloads (`billing_usage_alert`, `http_alert_origin_error`, `dos_attack_l7`, etc.) with exponential decay and `snapshot()` / `restore()` for Durable Object SQLite or KV.

## Usage

```ts
import { createBaro } from "@acoyfellow/baro";

const baro = createBaro({ halfLifeMs: 300_000 });

// In your Cloudflare Alert webhook handler:
baro.alert(await request.json());

// Before calling an LLM:
const decision = baro.route({
  prompt,
  toolCount: 4,
  retryCount: 0,
  background: false,
});
// -> { tier: "balanced", throttle: "allow", pressure: 0.45, latencyUs: 2.1, ... }
```

## Eval & Benchmark (`npm run verify`)

Verified on Node `v22.23.4` (`npm run typecheck && npm test && npm run eval && npm run bench`):

| policy | accuracy | runaway shed | sim cost | cost saved |
|---|---:|---:|---:|---:|
| `always-heavy` | 21% (5/24) | 0% (0/5) | 360 | 0% |
| `if-else-rules` | 96% (23/24) | 80% (4/5) | 82 | 77% |
| `baro` | **100% (24/24)** | **100% (5/5)** | **56** | **84%** |

Latency (10,000 iterations, `result.json`):
- **p50:** `1.7 µs` · **p95:** `3.1 µs` · **p99:** `3.4 µs` · **423,555 decisions/sec**

## Honest limits

- The eval corpus is a 24-case synthetic benchmark across 4 regimes (`normal`, `usage_spike`, `5xx_storm`, `runaway_loop`), not live production traffic yet.
- Default weights are handwired; next step is training/fitting `BaroWeights` on real trace logs (`(features, route, outcome)`).

MIT.
