export type ModelTier = "fast" | "balanced" | "reasoning";
export type ThrottleAction = "allow" | "delay" | "shed";

export type RouteRequest = {
  readonly prompt: string;
  readonly toolCount?: number;
  readonly retryCount?: number;
  readonly background?: boolean;
};

export type FeatureVector = readonly [number, number, number, number, number, number];

export type NamedFeatures = {
  readonly promptLenNorm: number;
  readonly codeDensity: number;
  readonly toolNorm: number;
  readonly retryNorm: number;
  readonly isBackground: number;
  readonly alertPressure: number;
};

export type BaroWeights = {
  readonly w1: readonly (readonly number[])[];
  readonly b1: readonly number[];
  readonly w2: readonly (readonly number[])[];
  readonly b2: readonly number[];
  readonly delayThreshold: number;
  readonly shedThreshold: number;
};

export type CircuitOutput = {
  readonly tier: ModelTier;
  readonly throttle: ThrottleAction;
  readonly throttleProb: number;
  readonly probs: {
    readonly fast: number;
    readonly balanced: number;
    readonly reasoning: number;
  };
  readonly hidden: readonly number[];
};

/**
 * Default handwired 6->6->4 MLP weights.
 * Inputs:  [promptLenNorm, codeDensity, toolNorm, retryNorm, isBackground, alertPressure]
 * Outputs: [logit_fast, logit_balanced, logit_reasoning, logit_throttle]
 */
export const DEFAULT_WEIGHTS: BaroWeights = {
  w1: [
    // h0: simple / short request
    [-1.8, -1.2, -1.5, -0.4, 0.9, 0.8],
    // h1: complex code / reasoning
    [1.7, 2.1, 1.6, 0.8, -1.1, -1.4],
    // h2: high alert pressure / cost-saving
    [0.1, 0.0, 0.2, 0.5, 1.2, 2.6],
    // h3: moderate tool work
    [0.9, 0.8, 1.3, 0.3, -0.4, -0.5],
    // h4: runaway / retry loop under pressure
    [0.2, 0.1, 0.6, 2.1, 1.4, 1.9],
    // h5: interactive urgency
    [0.5, 0.6, 0.4, 0.2, -1.8, -0.3],
  ],
  b1: [0.9, -0.7, -0.4, -0.3, -1.2, 0.2],
  w2: [
    // fast
    [1.9, -1.6, 1.8, -0.4, 0.9, -0.6],
    // balanced
    [-0.5, 0.7, 0.3, 1.6, -0.4, 0.7],
    // reasoning
    [-1.7, 2.3, -2.1, 0.2, -1.2, 0.9],
    // throttle (sigmoid -> allow / delay / shed)
    [-0.4, -0.3, 0.65, 0.1, 2.2, -1.1],
  ],
  b2: [0.2, 0.1, -0.5, -2.4],
  delayThreshold: 0.42,
  shedThreshold: 0.72,
};

const CODE_PATTERN = /[{}\[\]();=><]|```|\b(async|const|function|import|class|SELECT|curl|wrangler|git|vitest|tsc|sql)\b/g;

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

export const extractFeatures = (req: RouteRequest, alertPressure: number): { readonly vector: FeatureVector; readonly named: NamedFeatures } => {
  const prompt = req.prompt ?? "";
  const len = prompt.length;
  const promptLenNorm = clamp01(len / 600);
  const codeHits = (prompt.match(CODE_PATTERN) ?? []).length;
  const codeDensity = clamp01(codeHits / Math.max(8, len / 18));
  const toolNorm = clamp01((req.toolCount ?? 0) / 8);
  const retryNorm = clamp01((req.retryCount ?? 0) / 5);
  const isBackground = req.background ? 1 : 0;
  const pressure = clamp01(alertPressure);

  return {
    vector: [promptLenNorm, codeDensity, toolNorm, retryNorm, isBackground, pressure],
    named: { promptLenNorm, codeDensity, toolNorm, retryNorm, isBackground, alertPressure: pressure },
  };
};

/**
 * Deterministic, branchless-style fixed-op 6->6->4 forward pass.
 */
export const forward = (x: FeatureVector, weights: BaroWeights = DEFAULT_WEIGHTS): CircuitOutput => {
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
  const l3 = logits[3]!;

  const m = Math.max(l0, l1, l2);
  const e0 = Math.exp(l0 - m);
  const e1 = Math.exp(l1 - m);
  const e2 = Math.exp(l2 - m);
  const sum = e0 + e1 + e2;

  const fast = e0 / sum;
  const balanced = e1 / sum;
  const reasoning = e2 / sum;

  const tier: ModelTier =
    reasoning >= balanced && reasoning >= fast ? "reasoning" : balanced >= fast ? "balanced" : "fast";

  const throttleProb = 1 / (1 + Math.exp(-l3));
  const throttle: ThrottleAction =
    throttleProb >= weights.shedThreshold ? "shed" : throttleProb >= weights.delayThreshold ? "delay" : "allow";

  return {
    tier,
    throttle,
    throttleProb,
    probs: { fast, balanced, reasoning },
    hidden: h,
  };
};
