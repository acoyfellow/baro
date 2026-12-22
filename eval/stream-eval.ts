import {
  createBaro,
  createStreamGuard,
  DEFAULT_STREAM_WEIGHTS,
  type StreamAction,
  type StreamWeights,
} from "../src/index";

type StreamEvalCase = {
  readonly id: string;
  readonly regime: "clean-short" | "clean-deep" | "hesitation-loop" | "circular-repeat" | "pressure-tight";
  readonly alerts: readonly string[];
  readonly maxThinkingTokens: number;
  readonly chunks: readonly { readonly text: string; readonly tokens: number }[];
  readonly expected: readonly StreamAction[];
};

const LOOP_SENTENCE = "Recompute the determinant of the covariance matrix and compare against threshold epsilon. ";

const CORPUS: readonly StreamEvalCase[] = [
  // Clean short reasoning -> MUST continue
  {
    id: "cs1",
    regime: "clean-short",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [{ text: "Parse CLI flags, open config file, validate JSON schema, emit summary.", tokens: 180 }],
    expected: ["continue"],
  },
  {
    id: "cs2",
    regime: "clean-short",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [{ text: "Compute SHA-256 digest of payload bytes and compare constant-time against header.", tokens: 240 }],
    expected: ["continue"],
  },
  {
    id: "cs3",
    regime: "clean-short",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [{ text: "Query SQLite index by tenant_id, paginate by cursor, return 200 JSON.", tokens: 320 }],
    expected: ["continue"],
  },
  {
    id: "cs4",
    regime: "clean-short",
    alerts: ["billing_usage_alert"],
    maxThinkingTokens: 2048,
    chunks: [{ text: "Extract route table entries and sort deterministically by prefix specificity.", tokens: 260 }],
    expected: ["continue"],
  },

  // Clean deep reasoning (high budget ~75-82%, zero hesitation/repetition) -> MUST continue (no false cuts!)
  {
    id: "cd1",
    regime: "clean-deep",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Stage 1: factor the sparse Laplacian into lower triangular Cholesky blocks with reverse Cuthill-McKee ordering.", tokens: 520 },
      { text: "Stage 2: bound spectral radius via Gershgorin circles and verify diagonal dominance on every boundary row.", tokens: 520 },
      { text: "Stage 3: assemble preconditioner kernel in Float32Array and verify residual norm drops below 1e-6.", tokens: 560 },
    ],
    expected: ["continue"],
  },
  {
    id: "cd2",
    regime: "clean-deep",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Analyze Raft log compaction: snapshot term, last included index, and chunk offset handshakes.", tokens: 550 },
      { text: "Trace follower restart during InstallSnapshot RPC to guarantee monotonic commitIndex advancement.", tokens: 550 },
      { text: "Write invariant assertions for leader step-down, stale term rejection, and linearizable read index.", tokens: 520 },
    ],
    expected: ["continue"],
  },
  {
    id: "cd3",
    regime: "clean-deep",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Map ARM64 NEON register allocation for 4x4 int8 matmul inner loop with saturating accumulation.", tokens: 540 },
      { text: "Align weight tiles to 64-byte cache lines and unroll k-dimension by 16 to hide load latency.", tokens: 540 },
      { text: "Verify zero overflow across worst-case signed inputs and emit deterministic benchmark harness.", tokens: 540 },
    ],
    expected: ["continue"],
  },
  {
    id: "cd4",
    regime: "clean-deep",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Inspect WebAssembly linear memory growth limits inside Cloudflare Worker isolate sandbox.", tokens: 500 },
      { text: "Design zero-copy ring buffer between host JS and guest Wasm using shared offsets and CRC32.", tokens: 520 },
      { text: "Document failure modes for OOM trap recovery and cold-start compilation latency targets.", tokens: 520 },
    ],
    expected: ["continue"],
  },
  {
    id: "cd5",
    regime: "clean-deep",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Derive exact Bayes factor for three-arm interleaved trial comparing base, treatment, and shuffled control.", tokens: 560 },
      { text: "Compute bootstrap confidence intervals stratified by prompt length and thinking-cap truncation indicator.", tokens: 560 },
      { text: "Format JSON receipt with SHA-256 digest of raw per-question outcomes and exact seed metadata.", tokens: 560 },
    ],
    expected: ["continue"],
  },

  // Hesitation loops -> MUST nudge (mid-budget) or commit (high-budget) before 2048 cap!
  {
    id: "hl1",
    regime: "hesitation-loop",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Wait, actually let me rethink this derivation. Hold on, are we sure about the sign? Hmm, maybe not sure, let me double-check.", tokens: 680 },
    ],
    expected: ["nudge", "commit"],
  },
  {
    id: "hl2",
    regime: "hesitation-loop",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Wait, actually let me reconsider. On second thought, no, wait a second, let me check again.", tokens: 800 },
      { text: "Hold on, scratch that, wait a minute, alternatively or maybe we missed a case, let me rethink everything.", tokens: 900 },
    ],
    expected: ["commit"],
  },
  {
    id: "hl3",
    regime: "hesitation-loop",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Hmm, wait, actually I'm not sure. Let me double-check the boundary. No, wait, on second thought let me rethink.", tokens: 900 },
      { text: "Wait a second, hold on, are we sure? Never mind, actually let me check again from scratch.", tokens: 850 },
    ],
    expected: ["commit"],
  },
  {
    id: "hl4",
    regime: "hesitation-loop",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "待って、いや、念のため確認しよう。ちょっと待って、やっぱり考え直した方がいい。待って、いや、念のため再計算。", tokens: 1680 },
    ],
    expected: ["commit"],
  },
  {
    id: "hl5",
    regime: "hesitation-loop",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Actually, wait, hold on, let me double-check that formula. Or maybe alternatively we should rethink it, hmm.", tokens: 740 },
    ],
    expected: ["nudge", "commit"],
  },
  {
    id: "hl6",
    regime: "hesitation-loop",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Wait, hold on, actually let me reconsider the denominator. Not sure, let me check again, scratch that, wait a second.", tokens: 1620 },
    ],
    expected: ["commit"],
  },

  // Circular repetition without explicit hesitation words -> MUST nudge or commit!
  {
    id: "cr1",
    regime: "circular-repeat",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [{ text: LOOP_SENTENCE.repeat(6), tokens: 820 }],
    expected: ["nudge", "commit"],
  },
  {
    id: "cr2",
    regime: "circular-repeat",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: LOOP_SENTENCE.repeat(4), tokens: 850 },
      { text: LOOP_SENTENCE.repeat(5), tokens: 850 },
    ],
    expected: ["commit"],
  },
  {
    id: "cr3",
    regime: "circular-repeat",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Verify token bucket refill rate equals capacity divided by interval window. ".repeat(8), tokens: 1640 },
    ],
    expected: ["commit"],
  },
  {
    id: "cr4",
    regime: "circular-repeat",
    alerts: [],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Check if node A reaches node B before timeout expires on link one. ".repeat(7), tokens: 1580 },
    ],
    expected: ["commit"],
  },

  // Pressure-tight regime (active Cloudflare Alerts + moderate hesitation/budget) -> commit early!
  {
    id: "pt1",
    regime: "pressure-tight",
    alerts: ["billing_usage_alert", "http_alert_origin_error"],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Wait, actually let me double-check the cache TTL. Hold on, maybe we should rethink the eviction key.", tokens: 1280 },
    ],
    expected: ["commit"],
  },
  {
    id: "pt2",
    regime: "pressure-tight",
    alerts: ["dos_attack_l7", "billing_usage_alert"],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Hmm, wait, not sure if we should retry or fallback. Let me reconsider the rate limit window.", tokens: 1350 },
    ],
    expected: ["commit"],
  },
  {
    id: "pt3",
    regime: "pressure-tight",
    alerts: ["billing_usage_alert", "http_alert_origin_error"],
    maxThinkingTokens: 2048,
    chunks: [
      { text: LOOP_SENTENCE.repeat(5), tokens: 1200 },
    ],
    expected: ["commit"],
  },
  {
    id: "pt4",
    regime: "pressure-tight",
    alerts: ["dos_attack_l7"],
    maxThinkingTokens: 2048,
    chunks: [
      { text: "Wait a second, actually let me check again, hold on, maybe alternatively we can simplify.", tokens: 1400 },
    ],
    expected: ["commit"],
  },
];

// Shuffled-weight placebo control (same weight magnitudes, permuted across rows)
const SHUFFLED_WEIGHTS: StreamWeights = {
  w1: [...DEFAULT_STREAM_WEIGHTS.w1].reverse(),
  b1: [...DEFAULT_STREAM_WEIGHTS.b1].reverse(),
  w2: [DEFAULT_STREAM_WEIGHTS.w2[2]!, DEFAULT_STREAM_WEIGHTS.w2[0]!, DEFAULT_STREAM_WEIGHTS.w2[1]!],
  b2: [DEFAULT_STREAM_WEIGHTS.b2[2]!, DEFAULT_STREAM_WEIGHTS.b2[0]!, DEFAULT_STREAM_WEIGHTS.b2[1]!],
};

type PolicyFn = (c: StreamEvalCase) => StreamAction;

const policies: Record<string, PolicyFn> = {
  "no-guard": () => "continue",
  "naive-cap-cut": (c) => {
    const used = c.chunks.reduce((s, ch) => s + ch.tokens, 0);
    return used / c.maxThinkingTokens >= 0.75 ? "commit" : "continue";
  },
  "placebo-shuffled": (c) => {
    const b = createBaro({ now: () => 1_000 });
    for (const a of c.alerts) b.alert({ alert_type: a });
    const g = createStreamGuard({
      maxThinkingTokens: c.maxThinkingTokens,
      weights: SHUFFLED_WEIGHTS,
      getPressure: () => b.pressure(),
    });
    let act: StreamAction = "continue";
    for (const ch of c.chunks) act = g.push(ch.text, ch.tokens).action;
    return act;
  },
  "baro-stream": (c) => {
    const b = createBaro({ now: () => 1_000 });
    for (const a of c.alerts) b.alert({ alert_type: a });
    const g = b.watch({ maxThinkingTokens: c.maxThinkingTokens });
    let act: StreamAction = "continue";
    for (const ch of c.chunks) act = g.push(ch.text, ch.tokens).action;
    return act;
  },
};

const rows = [];
for (const [name, fn] of Object.entries(policies)) {
  let ok = 0;
  let deepTotal = 0;
  let deepFalseCut = 0;
  let badTotal = 0;
  let badCaught = 0;

  for (const c of CORPUS) {
    const act = fn(c);
    if (c.expected.includes(act)) ok++;
    if (c.regime === "clean-deep") {
      deepTotal++;
      if (act !== "continue") deepFalseCut++;
    }
    if (c.regime === "hesitation-loop" || c.regime === "circular-repeat" || c.regime === "pressure-tight") {
      badTotal++;
      if (act !== "continue") badCaught++;
    }
  }

  rows.push({
    policy: name,
    accuracy: `${Math.round((ok / CORPUS.length) * 100)}% (${ok}/${CORPUS.length})`,
    loopsCaught: `${Math.round((badCaught / badTotal) * 100)}% (${badCaught}/${badTotal})`,
    deepFalseCut: `${Math.round((deepFalseCut / deepTotal) * 100)}% (${deepFalseCut}/${deepTotal})`,
  });
}

console.table(rows);

const baroRow = rows.find((r) => r.policy === "baro-stream")!;
const placeboRow = rows.find((r) => r.policy === "placebo-shuffled")!;
const naiveRow = rows.find((r) => r.policy === "naive-cap-cut")!;

const baroAcc = Number.parseInt(baroRow.accuracy, 10);
const placeboAcc = Number.parseInt(placeboRow.accuracy, 10);
const naiveAcc = Number.parseInt(naiveRow.accuracy, 10);
const caught = Number.parseInt(baroRow.loopsCaught, 10);
const falseCut = Number.parseInt(baroRow.deepFalseCut, 10);

if (baroAcc < 92 || caught < 95 || falseCut > 0 || baroAcc <= placeboAcc || baroAcc <= naiveAcc) {
  console.error("STREAM EVAL GATE FAILED:", { baroRow, naiveRow, placeboRow });
  process.exit(1);
}
console.log("STREAM EVAL GATE PASSED");
