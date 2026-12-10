import { describe, expect, it } from "vitest";
import { createBaro, DEFAULT_WEIGHTS, extractFeatures, forward, parseCloudflareAlert, PressureController } from "../src/index";

describe("baro circuit", () => {
  it("is bit-for-bit deterministic and JSON-serializable", () => {
    const { vector } = extractFeatures(
      { prompt: "Refactor worker.ts to use DurabilityAlarms and run vitest.", toolCount: 4, retryCount: 0, background: false },
      0.25,
    );
    const a = forward(vector, DEFAULT_WEIGHTS);
    const serialized = JSON.parse(JSON.stringify(DEFAULT_WEIGHTS));
    const b = forward(vector, serialized);

    expect(a).toEqual(b);
    expect(a.probs.fast + a.probs.balanced + a.probs.reasoning).toBeCloseTo(1, 6);
  });

  it("routes simple questions to fast and heavy refactors to reasoning at zero pressure", () => {
    const baro = createBaro({ now: () => 1_000 });
    const simple = baro.route({ prompt: "what port is dev on?", toolCount: 0 });
    const heavy = baro.route({
      prompt: "Refactor site/worker/program.ts to integrate DurabilityAlarms + DurabilitySocket, run tsc, oxlint, vitest, and verify SIGKILL recovery across 3 Durable Object instances.",
      toolCount: 6,
    });

    expect(simple.tier).toBe("fast");
    expect(simple.throttle).toBe("allow");
    expect(heavy.tier).toBe("reasoning");
    expect(heavy.throttle).toBe("allow");
  });

  it("shifts routing and sheds runaway background retry loops under Cloudflare Alert pressure", () => {
    let now = 10_000;
    const baro = createBaro({ now: () => now, halfLifeMs: 60_000 });

    baro.alert({ alert_type: "billing_usage_alert", name: "Workers usage" });
    baro.alert({ alert_type: "http_alert_origin_error", name: "5xx spike" });
    expect(baro.pressure()).toBeCloseTo(0.8, 4);

    const runaway = baro.route({
      prompt: "retry failed webhook sync #4",
      toolCount: 4,
      retryCount: 4,
      background: true,
    });

    expect(runaway.tier).toBe("fast");
    expect(runaway.throttle).toBe("shed");

    // Pressure decays by half after one half-life
    now += 60_000;
    expect(baro.pressure()).toBeCloseTo(0.4, 4);
  });
});

describe("Cloudflare Alert parser & PressureController", () => {
  it("parses valid ANS payloads and rejects malformed input", () => {
    expect(parseCloudflareAlert({ alert_type: "dos_attack_l7", name: "L7" })).toEqual({ alertType: "dos_attack_l7", name: "L7" });
    expect(parseCloudflareAlert(null)).toBeNull();
    expect(parseCloudflareAlert({})).toBeNull();
    expect(parseCloudflareAlert({ alert_type: "" })).toBeNull();
  });

  it("snapshots and restores pressure state cleanly", () => {
    let now = 5_000;
    const a = new PressureController({ now: () => now, halfLifeMs: 10_000 });
    a.ingest({ alert_type: "dos_attack_l7" });
    const snap = a.snapshot();

    const b = new PressureController({ now: () => now, halfLifeMs: 10_000 });
    b.restore(snap);
    expect(b.pressure()).toBeCloseTo(0.65, 4);

    now += 10_000;
    expect(b.pressure()).toBeCloseTo(0.325, 4);
  });
});
