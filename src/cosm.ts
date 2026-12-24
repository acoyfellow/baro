import { clamp01, type ModelTier, type ThrottleAction } from "./circuit";

export type BaroCosmState = {
  /** Live alert pressure, 0..1. */
  readonly pressure: number;
  /** Tier of the most recent route decision. */
  readonly tier?: ModelTier;
  /** Concrete model id the caller mapped the tier to. */
  readonly model?: string;
  /** Verdict of the most recent route decision. */
  readonly throttle?: ThrottleAction;
  /** Median routing latency in microseconds, see `p50`. */
  readonly p50Us?: number;
};

/** Upper bound on an emitted COSM/2 wire, in bytes. */
export const MAX_COSM_BYTES = 220;

/**
 * Quote a value for the wire. Only plain ASCII id characters survive, so quotes, brackets, markup and
 * terminal control bytes can never reach the parser, and string length equals byte length.
 */
const quote = (value: unknown, max: number): string => {
  const s = String(value).replace(/[^A-Za-z0-9 ._:/@%+-]+/g, "?").trim();
  return `"${s.length > max ? `${s.slice(0, max - 1)}~` : s}"`;
};

const formatPressure = (p: number): string => {
  if (!Number.isFinite(p)) return "n/a";
  const pct = Math.round(clamp01(p) * 100);
  const level = pct >= 70 ? "high" : pct >= 40 ? "elevated" : pct > 0 ? "low" : "clear";
  return `${pct}% ${level}`;
};

const formatLatency = (us: number | undefined): string => {
  if (us === undefined || !Number.isFinite(us) || us < 0) return "n/a";
  return us < 1000 ? `${us.toFixed(1)}us` : `${(us / 1000).toFixed(1)}ms`;
};

/** Median of the samples, or undefined when there are none. */
export const p50 = (samples: readonly number[]): number | undefined => {
  const s = samples.filter(Number.isFinite).sort((a, b) => a - b);
  if (s.length === 0) return undefined;
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1]! + s[mid]!) / 2;
};

/** Render baro state as a single-line COSM/2 card, at most `MAX_COSM_BYTES`. */
export const emitBaroCosm = (state: BaroCosmState): string => {
  const metrics = [
    `m Route ${quote(state.tier ?? "none", 12)}`,
    ...(state.model ? [`m Model ${quote(state.model, 48)}`] : []),
    `m Pressure ${quote(formatPressure(state.pressure), 14)}`,
    `m p50 ${quote(formatLatency(state.p50Us), 12)}`,
    `m Throttle ${quote(state.throttle ?? "none", 12)}`,
  ];
  return `c[h baro;r[${metrics.join(";")}]]`;
};

/** The same card framed as an `OSC 9999` terminal sequence (BEL-terminated). */
export const emitBaroOsc9999 = (state: BaroCosmState): string => `\x1b]9999;${emitBaroCosm(state)}\x07`;
