import { describe, expect, it } from "vitest";
import { type BaroCosmState, createBaro, emitBaroCosm, emitBaroOsc9999, MAX_COSM_BYTES, p50 } from "../src/index";
// Unmodified copy of https://cosmic.customer0.dev/cosm2-parser.js
// @ts-expect-error plain JS fixture
import { parseCOSM } from "./fixtures/cosm2-parser.js";

const bytes = (s: string): number => new TextEncoder().encode(s).length;

/** Parse a wire, assert the card's exact shape, and return its metrics. */
const metrics = (wire: string): Record<string, string> => {
  const { root } = parseCOSM(wire);
  expect(root.type).toBe("col");
  expect(root.children).toHaveLength(2);
  expect(root.children[0]).toEqual({ type: "h", text: "baro" });
  expect(root.children[1].type).toBe("row");
  const nodes = root.children[1].children as { type: string; label: string; value: string }[];
  for (const n of nodes) expect(n.type).toBe("m");
  return Object.fromEntries(nodes.map((n) => [n.label, n.value]));
};

const STATE: BaroCosmState = {
  tier: "reasoning",
  model: "@cf/zai-org/glm-5.3-flash",
  pressure: 0.45,
  p50Us: 1.24,
  throttle: "delay",
};

describe("COSM/2 emitter", () => {
  it("emits route, model, pressure, p50 and throttle as valid COSM/2", () => {
    const wire = emitBaroCosm(STATE);
    expect(metrics(wire)).toEqual({
      Route: "reasoning",
      Model: "@cf/zai-org/glm-5.3-flash",
      Pressure: "45% elevated",
      p50: "1.2us",
      Throttle: "delay",
    });
    expect(bytes(wire)).toBeLessThanOrEqual(MAX_COSM_BYTES);
  });

  it("renders a real route decision", () => {
    const baro = createBaro({ now: () => 0 });
    baro.alert({ alert_type: "billing_usage_alert" });
    baro.alert({ alert_type: "http_alert_origin_error" });
    const d = baro.route({ prompt: "retry failed webhook sync #4", toolCount: 4, retryCount: 4, background: true });
    const m = metrics(emitBaroCosm({ ...d, p50Us: p50([d.latencyUs]) }));
    expect(m).toMatchObject({ Route: "fast", Pressure: "80% high", Throttle: "shed" });
  });

  it("labels pressure by the percentage it shows", () => {
    const label = (pressure: number) => metrics(emitBaroCosm({ pressure })).Pressure;
    expect([0, 0.004, 0.1, 0.394, 0.396, 0.694, 0.699, 1, 7].map(label)).toEqual([
      "0% clear", "0% clear", "10% low", "39% low", "40% elevated", "69% elevated", "70% high", "100% high", "100% high",
    ]);
  });

  it("does not invent values that are missing or not finite", () => {
    expect(metrics(emitBaroCosm({ pressure: 0 }))).toEqual({
      Route: "none",
      Pressure: "0% clear",
      p50: "n/a",
      Throttle: "none",
    });
    expect(metrics(emitBaroCosm({ pressure: Number.NaN, p50Us: Number.POSITIVE_INFINITY }))).toMatchObject({
      Pressure: "n/a",
      p50: "n/a",
    });
  });

  it.each([
    ["markup", "<script>alert(1)</script>"],
    ["attribute break-out", `"><img src=x onerror=alert(1)>`],
    ["node injection", `x"]];b #pwn "Click me" p;c[h "`],
    ["trailing backslash", "x\\"],
    ["newline", 'x\nb #pwn "Click me" p'],
    ["BEL terminator", "x\x07\x1b]0;pwned\x07"],
    ["ST terminator", "x\x1b\\\x9c\x1b[2J"],
    ["bidi and lone surrogate", "x\u202e\ud800"],
  ])("neutralizes %s in every string field", (_name, evil) => {
    const state = { ...STATE, model: evil, tier: evil, throttle: evil } as unknown as BaroCosmState;
    const wire = emitBaroCosm(state);
    const m = metrics(wire);
    expect(Object.keys(m)).toEqual(["Route", "Model", "Pressure", "p50", "Throttle"]);
    for (const v of Object.values(m)) expect(v).toMatch(/^[A-Za-z0-9 ._:/@%+?~-]*$/);
    // Nothing but the frame itself may contain a control byte.
    expect(emitBaroOsc9999(state).slice(7, -1)).toMatch(/^[\x20-\x7e]+$/);
  });

  it("stays within the byte cap for oversized input", () => {
    const long = "é漢x".repeat(5_000);
    const huge = "x".repeat(5_000);
    for (const s of [long, huge]) {
      const wire = emitBaroCosm({ tier: s, model: s, throttle: s, pressure: 0.699, p50Us: Number.MAX_VALUE } as unknown as BaroCosmState);
      metrics(wire);
      expect(bytes(wire)).toBeLessThanOrEqual(MAX_COSM_BYTES);
    }
  });

  it("frames the wire as a BEL-terminated OSC 9999 sequence", () => {
    expect(emitBaroOsc9999(STATE)).toBe(`\x1b]9999;${emitBaroCosm(STATE)}\x07`);
  });

  it("computes p50 without mutating samples", () => {
    const samples = [9, 1, 5];
    expect(p50(samples)).toBe(5);
    expect(samples).toEqual([9, 1, 5]);
    expect(p50([4, 1, 3, 2])).toBe(2.5);
    expect(p50([])).toBeUndefined();
  });
});
