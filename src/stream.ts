import { clamp01 } from "./circuit";

export type StreamAction = "continue" | "nudge" | "commit";

export type StreamFeatureVector = readonly [number, number, number, number, number, number];

export type StreamNamedFeatures = {
  readonly budgetUsed: number;
  readonly hesitationDensity: number;
  readonly repetitionRatio: number;
  readonly progressDeficit: number;
  readonly burnVelocity: number;
  readonly alertPressure: number;
};

export type StreamWeights = {
  readonly w1: readonly (readonly number[])[];
  readonly b1: readonly number[];
  readonly w2: readonly (readonly number[])[];
  readonly b2: readonly number[];
};

export type StreamCircuitOutput = {
  readonly action: StreamAction;
  readonly probs: {
    readonly continue: number;
    readonly nudge: number;
    readonly commit: number;
  };
  readonly truncationRisk: number;
  readonly hidden: readonly number[];
};

export type StreamGuardOptions = {
  /** Fixed thinking token budget (e.g. 2048). Defaults to 2048. */
  readonly maxThinkingTokens?: number;
  /** Optional custom handwired weights. */
  readonly weights?: StreamWeights;
  /** Optional live alert pressure reader (0..1). */
  readonly getPressure?: () => number;
  /** Rolling character window retained for feature extraction. Defaults to 2400. */
  readonly windowChars?: number;
};

export type StreamDecision = StreamCircuitOutput & {
  readonly tokensUsed: number;
  readonly maxThinkingTokens: number;
  readonly budgetRemaining: number;
  readonly pressure: number;
  readonly features: StreamNamedFeatures;
  readonly latencyUs: number;
};

export type StreamSnapshot = {
  readonly tokensUsed: number;
  readonly maxThinkingTokens: number;
  readonly buffer: string;
  readonly prevHesitation: number;
  readonly chunks: number;
};

export type StreamGuard = {
  readonly push: (chunk: string, tokenDelta?: number) => StreamDecision;
  readonly inspect: () => StreamDecision;
  readonly reset: () => void;
  readonly snapshot: () => StreamSnapshot;
  readonly restore: (snap: StreamSnapshot) => void;
};

/**
 * Default handwired 6->6->3 MLP weights for in-stream thinking hesitation & cap-truncation guarding.
 * Inputs:  [budgetUsed, hesitationDensity, repetitionRatio, progressDeficit, burnVelocity, alertPressure]
 * Outputs: [logit_continue, logit_nudge, logit_commit]
 */
export const DEFAULT_STREAM_WEIGHTS: StreamWeights = {
  w1: [
    // h0: healthy forward progress (low hesitation, low repetition, reasonable budget)
    [-1.1, -2.4, -2.2, -1.6, -1.0, -0.8],
    // h1: active hesitation / backtracking thrash
    [0.5, 2.8, 0.9, 0.6, 1.5, 0.4],
    // h2: circular repetition / stalled reasoning
    [0.6, 0.8, 3.0, 2.2, 0.4, 0.3],
    // h3: cap-truncation cliff (high budget + thrash/stall)
    [2.6, 1.6, 1.5, 1.1, 0.8, 0.7],
    // h4: Cloudflare Alert pressure-tightened leash
    [1.3, 1.1, 0.9, 0.5, 0.4, 2.4],
    // h5: clean deep synthesis (high budget, very low hesitation & repetition -> protect!)
    [1.6, -2.8, -2.6, -2.0, -1.2, -0.9],
  ],
  b1: [1.5, -0.75, -0.85, -1.95, -1.35, -0.35],
  w2: [
    // continue
    [2.2, -1.6, -1.7, -2.3, -1.2, 2.1],
    // nudge (early stabilization cue before committing)
    [-0.9, 2.1, 1.8, -0.4, 1.0, -1.2],
    // commit (force answer before cap truncation or runaway burn)
    [-1.8, 0.7, 1.0, 2.9, 1.8, -1.9],
  ],
  b2: [0.25, -0.35, -0.85],
};

// Hesitation / backtracking markers (EN + JA)
const HESITATION_PATTERN =
  /\b(wait|actually|hold on|hmm+|let me rethink|let me reconsider|on second thought|no,\s*wait|or maybe|let me double[- ]?check|are we sure|not sure|let me check again|wait a second|wait a minute|scratch that|never\s*mind|alternatively|re-?evaluating)\b|待って|いや、|念のため|ちょっと待|やっぱり|考え直/gi;

const WORD_PATTERN = /[a-z0-9_]+|[\u3040-\u30ff\u4e00-\u9fff]+/gi;

/** Rough ~4 chars/token estimator when caller does not supply exact token counts. */
export const estimateTokens = (text: string): number => {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
};

const countHesitation = (text: string): number => {
  if (!text) return 0;
  const m = text.match(HESITATION_PATTERN);
  return m ? m.length : 0;
};

/**
 * Compute 3-gram repetition ratio (0..1) and tail progress deficit (0..1)
 * in a single fast pass over tokenized words.
 */
const analyzeWindow = (text: string): { readonly repetitionRatio: number; readonly progressDeficit: number; readonly wordCount: number } => {
  const words = text.toLowerCase().match(WORD_PATTERN);
  if (!words || words.length < 9) {
    return { repetitionRatio: 0, progressDeficit: 0, wordCount: words ? words.length : 0 };
  }

  const n = words.length;
  // 3-gram repetition across the window
  const seen3 = new Set<string>();
  let dup3 = 0;
  const total3 = n - 2;
  for (let i = 0; i < total3; i++) {
    const g = `${words[i]} ${words[i + 1]} ${words[i + 2]}`;
    if (seen3.has(g)) dup3++;
    else seen3.add(g);
  }
  const repetitionRatio = clamp01((dup3 / Math.max(1, total3)) * 1.8);

  // Progress deficit: fraction of tail 30% words already seen in the first 70%
  const split = Math.floor(n * 0.7);
  const headVocab = new Set<string>();
  for (let i = 0; i < split; i++) headVocab.add(words[i]!);
  let tailTotal = 0;
  let tailOld = 0;
  for (let i = split; i < n; i++) {
    tailTotal++;
    if (headVocab.has(words[i]!)) tailOld++;
  }
  const overlap = tailTotal > 0 ? tailOld / tailTotal : 0;
  // Natural prose has ~0.45-0.65 overlap; >0.82 indicates stalled spinning
  const progressDeficit = clamp01((overlap - 0.58) / 0.36);

  return { repetitionRatio, progressDeficit, wordCount: n };
};

export const extractStreamFeatures = (
  buffer: string,
  tokensUsed: number,
  maxThinkingTokens: number,
  prevHesitation: number,
  alertPressure: number,
): { readonly vector: StreamFeatureVector; readonly named: StreamNamedFeatures } => {
  const budgetUsed = clamp01(tokensUsed / Math.max(1, maxThinkingTokens));
  const { repetitionRatio, progressDeficit, wordCount } = analyzeWindow(buffer);

  // Normalize hesitation hits per ~35 words (so 4+ hesitation phrases in ~120 words -> ~1.0)
  const hits = countHesitation(buffer);
  const denom = Math.max(3.5, wordCount / 32);
  const hesitationDensity = clamp01(hits / denom);

  // Acceleration of hesitation relative to previous check
  const burnVelocity = clamp01((hesitationDensity - prevHesitation) * 2.2 + (hesitationDensity > 0.45 ? 0.35 : 0));
  const pressure = clamp01(alertPressure);

  return {
    vector: [budgetUsed, hesitationDensity, repetitionRatio, progressDeficit, burnVelocity, pressure],
    named: {
      budgetUsed,
      hesitationDensity,
      repetitionRatio,
      progressDeficit,
      burnVelocity,
      alertPressure: pressure,
    },
  };
};

/**
 * Deterministic, fixed-op 6->6->3 forward pass for in-stream thinking guard.
 */
export const forwardStream = (x: StreamFeatureVector, weights: StreamWeights = DEFAULT_STREAM_WEIGHTS): StreamCircuitOutput => {
  const h: number[] = [];
  for (let i = 0; i < weights.b1.length; i++) {
    const row = weights.w1[i]!;
    let s = weights.b1[i]!;
    for (let j = 0; j < x.length; j++) s += row[j]! * x[j]!;
    h.push(s > 0 ? s : 0);
  }

  const logits: number[] = [];
  for (let i = 0; i < weights.b2.length; i++) {
    const row = weights.w2[i]!;
    let s = weights.b2[i]!;
    for (let j = 0; j < h.length; j++) s += row[j]! * h[j]!;
    logits.push(s);
  }

  const l0 = logits[0]!;
  const l1 = logits[1]!;
  const l2 = logits[2]!;

  const m = Math.max(l0, l1, l2);
  const e0 = Math.exp(l0 - m);
  const e1 = Math.exp(l1 - m);
  const e2 = Math.exp(l2 - m);
  const sum = e0 + e1 + e2;

  const pContinue = e0 / sum;
  const pNudge = e1 / sum;
  const pCommit = e2 / sum;

  const action: StreamAction =
    pCommit >= pNudge && pCommit >= pContinue ? "commit" : pNudge >= pContinue ? "nudge" : "continue";

  const truncationRisk = clamp01(pCommit + 0.45 * pNudge);

  return {
    action,
    probs: { continue: pContinue, nudge: pNudge, commit: pCommit },
    truncationRisk,
    hidden: h,
  };
};

export const createStreamGuard = (options: StreamGuardOptions = {}): StreamGuard => {
  const maxThinkingTokens = Math.max(1, options.maxThinkingTokens ?? 2048);
  const weights = options.weights ?? DEFAULT_STREAM_WEIGHTS;
  const getPressure = options.getPressure ?? (() => 0);
  const windowChars = Math.max(400, options.windowChars ?? 2400);

  let tokensUsed = 0;
  let buffer = "";
  let prevHesitation = 0;
  let chunks = 0;

  const evaluate = (): StreamDecision => {
    const t0 = performance.now();
    const pressure = clamp01(getPressure());
    const { vector, named } = extractStreamFeatures(buffer, tokensUsed, maxThinkingTokens, prevHesitation, pressure);
    const out = forwardStream(vector, weights);
    const latencyUs = Math.round((performance.now() - t0) * 1000 * 10) / 10;
    return {
      ...out,
      tokensUsed,
      maxThinkingTokens,
      budgetRemaining: Math.max(0, maxThinkingTokens - tokensUsed),
      pressure,
      features: named,
      latencyUs,
    };
  };

  return {
    push(chunk: string, tokenDelta?: number): StreamDecision {
      if (chunk) {
        buffer += chunk;
        if (buffer.length > windowChars) {
          buffer = buffer.slice(buffer.length - windowChars);
        }
      }
      tokensUsed += tokenDelta !== undefined ? Math.max(0, tokenDelta) : estimateTokens(chunk);
      chunks++;
      const decision = evaluate();
      prevHesitation = decision.features.hesitationDensity;
      return decision;
    },
    inspect(): StreamDecision {
      return evaluate();
    },
    reset(): void {
      tokensUsed = 0;
      buffer = "";
      prevHesitation = 0;
      chunks = 0;
    },
    snapshot(): StreamSnapshot {
      return { tokensUsed, maxThinkingTokens, buffer, prevHesitation, chunks };
    },
    restore(snap: StreamSnapshot): void {
      tokensUsed = Math.max(0, snap.tokensUsed);
      buffer = snap.buffer.slice(-windowChars);
      prevHesitation = clamp01(snap.prevHesitation);
      chunks = Math.max(0, snap.chunks);
    },
  };
};
