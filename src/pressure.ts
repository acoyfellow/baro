import { clamp01 } from "./circuit";

export type AlertEvent = {
  readonly alertType: string;
  readonly bump: number;
  readonly at: number;
  readonly name?: string;
};

export type PressureSnapshot = {
  readonly pressure: number;
  readonly updatedAt: number;
  readonly events: readonly AlertEvent[];
};

export type PressureOptions = {
  /** Half-life for exponential pressure decay in ms. Defaults to 300_000 (5 min). */
  readonly halfLifeMs?: number;
  /** Per-alert-type pressure bumps (0..1). */
  readonly weights?: Readonly<Record<string, number>>;
  /** Default bump for unknown Cloudflare alert types. Defaults to 0.30. */
  readonly defaultBump?: number;
  /** Max recent alert events retained in snapshot. Defaults to 16. */
  readonly maxEvents?: number;
  /** Injectable clock for deterministic tests. */
  readonly now?: () => number;
};

export const DEFAULT_ALERT_WEIGHTS: Readonly<Record<string, number>> = {
  billing_usage_alert: 0.45,
  http_alert_origin_error: 0.35,
  http_alert_edge_error: 0.35,
  dos_attack_l7: 0.65,
  health_check_status_notification: 0.3,
  tunnel_health_event: 0.25,
};

export type CloudflareAlertPayload = {
  readonly alert_type?: string;
  readonly name?: string;
  readonly text?: string;
  readonly data?: Record<string, unknown>;
};

export const parseCloudflareAlert = (payload: unknown): { readonly alertType: string; readonly name?: string } | null => {
  if (typeof payload !== "object" || payload === null) return null;
  const obj = payload as Record<string, unknown>;
  const rawType = obj.alert_type ?? obj.alertType;
  if (typeof rawType !== "string" || rawType.trim() === "") return null;
  const name = typeof obj.name === "string" ? obj.name : undefined;
  return { alertType: rawType.trim(), name };
};

export class PressureController {
  private level = 0;
  private updatedAt: number;
  private events: AlertEvent[] = [];
  private readonly halfLifeMs: number;
  private readonly weights: Readonly<Record<string, number>>;
  private readonly defaultBump: number;
  private readonly maxEvents: number;
  private readonly now: () => number;

  constructor(options: PressureOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.updatedAt = this.now();
    this.halfLifeMs = options.halfLifeMs ?? 300_000;
    this.weights = { ...DEFAULT_ALERT_WEIGHTS, ...(options.weights ?? {}) };
    this.defaultBump = options.defaultBump ?? 0.3;
    this.maxEvents = options.maxEvents ?? 16;
  }

  pressure(at = this.now()): number {
    const elapsed = Math.max(0, at - this.updatedAt);
    if (this.level <= 0 || this.halfLifeMs <= 0) return 0;
    const decayed = this.level * Math.pow(0.5, elapsed / this.halfLifeMs);
    return decayed < 1e-4 ? 0 : clamp01(decayed);
  }

  ingest(payload: unknown, at = this.now()): { readonly accepted: boolean; readonly pressure: number; readonly event?: AlertEvent } {
    const parsed = parseCloudflareAlert(payload);
    if (parsed === null) return { accepted: false, pressure: this.pressure(at) };

    if (parsed.alertType === "clear") {
      this.level = 0;
      this.updatedAt = at;
      this.events = [];
      return { accepted: true, pressure: 0 };
    }

    const bump = clamp01(this.weights[parsed.alertType] ?? this.defaultBump);
    const next = clamp01(this.pressure(at) + bump);
    const event: AlertEvent = { alertType: parsed.alertType, bump, at, name: parsed.name };

    this.level = next;
    this.updatedAt = at;
    this.events = [event, ...this.events].slice(0, this.maxEvents);

    return { accepted: true, pressure: next, event };
  }

  snapshot(): PressureSnapshot {
    return {
      pressure: this.level,
      updatedAt: this.updatedAt,
      events: [...this.events],
    };
  }

  restore(snap: PressureSnapshot): void {
    this.level = clamp01(snap.pressure);
    this.updatedAt = snap.updatedAt;
    this.events = [...snap.events].slice(0, this.maxEvents);
  }
}
