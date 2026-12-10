import {
  type BaroWeights,
  type CircuitOutput,
  DEFAULT_WEIGHTS,
  extractFeatures,
  forward,
  type NamedFeatures,
  type RouteRequest,
} from "./circuit";
import { PressureController, type PressureOptions, type PressureSnapshot } from "./pressure";

export type BaroOptions = PressureOptions & {
  readonly weights?: BaroWeights;
};

export type RouteDecision = CircuitOutput & {
  readonly pressure: number;
  readonly features: NamedFeatures;
  readonly latencyUs: number;
};

export type Baro = {
  readonly route: (req: RouteRequest) => RouteDecision;
  readonly alert: (payload: unknown) => { readonly accepted: boolean; readonly pressure: number };
  readonly pressure: () => number;
  readonly snapshot: () => PressureSnapshot;
  readonly restore: (snap: PressureSnapshot) => void;
};

export const createBaro = (options: BaroOptions = {}): Baro => {
  const weights = options.weights ?? DEFAULT_WEIGHTS;
  const controller = new PressureController(options);

  return {
    route(req: RouteRequest): RouteDecision {
      const t0 = performance.now();
      const pressure = controller.pressure();
      const { vector, named } = extractFeatures(req, pressure);
      const out = forward(vector, weights);
      const latencyUs = Math.round((performance.now() - t0) * 1000 * 10) / 10;
      return { ...out, pressure, features: named, latencyUs };
    },
    alert(payload: unknown) {
      const res = controller.ingest(payload);
      return { accepted: res.accepted, pressure: res.pressure };
    },
    pressure: () => controller.pressure(),
    snapshot: () => controller.snapshot(),
    restore: (snap) => controller.restore(snap),
  };
};
