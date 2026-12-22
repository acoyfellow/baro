import { describe, expect, it } from "vitest";
import { createBaro, createStreamGuard, DEFAULT_STREAM_WEIGHTS, extractStreamFeatures, forwardStream } from "../src/index";

describe("baro stream hesitation guard", () => {
  it("is bit-for-bit deterministic and JSON-serializable", () => {
    const { vector } = extractStreamFeatures(
      "Wait, actually let me rethink that step. Hold on, maybe we should double-check the invariant.",
      900,
      2048,
      0.2,
      0.3,
    );
    const a = forwardStream(vector, DEFAULT_STREAM_WEIGHTS);
    const serialized = JSON.parse(JSON.stringify(DEFAULT_STREAM_WEIGHTS));
    const b = forwardStream(vector, serialized);

    expect(a).toEqual(b);
    expect(a.probs.continue + a.probs.nudge + a.probs.commit).toBeCloseTo(1, 6);
  });

  it("allows clean, productive deep reasoning up to ~80% of budget without false cuts", () => {
    const baro = createBaro({ now: () => 1_000 });
    const guard = baro.watch({ maxThinkingTokens: 2048 });

    const chunks = [
      "Step 1: parse the SQLite WAL header and verify page checksums across frames 0 through 14.",
      "Step 2: map each Durable Object alarm epoch to its monotonic sequence counter in memory.",
      "Step 3: derive the closed-form latency bound using exponential decay with half-life 300s.",
      "Step 4: prove idempotency under duplicate webhook delivery by keying on alert hash + timestamp.",
      "Step 5: construct minimal reproduction harness covering boundary transitions and clock skew.",
    ];

    let last = guard.inspect();
    for (const c of chunks) {
      last = guard.push(c, 320); // 1600 / 2048 = 78.1% budget, clean progress
    }

    expect(last.tokensUsed).toBe(1600);
    expect(last.action).toBe("continue");
  });

  it("nudges early and commits before cap truncation on a hesitation loop", () => {
    const baro = createBaro({ now: () => 1_000 });
    const guard = baro.watch({ maxThinkingTokens: 2048 });

    const d1 = guard.push(
      "Wait, actually let me rethink this. Hold on, are we sure about that? On second thought, let me double-check, hmm, or maybe not sure.",
      520,
    );
    expect(["nudge", "commit"]).toContain(d1.action);

    const d2 = guard.push(
      "No, wait a second, actually let me reconsider again. Scratch that, hold on, let me check again, wait a minute, alternatively maybe we got it wrong.",
      1150,
    );
    expect(d2.action).toBe("commit");
    expect(d2.tokensUsed).toBeLessThan(2048);
  });

  it("catches circular repetition even without explicit hesitation words", () => {
    const guard = createStreamGuard({ maxThinkingTokens: 2048 });
    const loop = "Check the routing matrix weights for layer two and verify the softmax sum equals one. ";
    const d = guard.push(loop.repeat(8), 1550);

    expect(d.features.repetitionRatio).toBeGreaterThan(0.5);
    expect(["nudge", "commit"]).toContain(d.action);
  });

  it("detects Japanese hesitation markers too", () => {
    const guard = createStreamGuard({ maxThinkingTokens: 2048 });
    const d = guard.push(
      "待って、いや、念のためもう一度確認しよう。ちょっと待って、やっぱり考え直した方がいいかもしれない。待って、いや、念のため再計算。",
      1650,
    );
    expect(d.features.hesitationDensity).toBeGreaterThan(0.5);
    expect(d.action).toBe("commit");
  });

  it("tightens the leash under active Cloudflare Alert pressure", () => {
    const baro = createBaro({ now: () => 1_000 });
    const text = "Wait, actually let me double-check the query plan. Hold on, maybe we should rethink the index.";

    const calmGuard = baro.watch({ maxThinkingTokens: 2048 });
    const calm = calmGuard.push(text, 1250);

    baro.alert({ alert_type: "billing_usage_alert" });
    baro.alert({ alert_type: "http_alert_origin_error" });
    expect(baro.pressure()).toBeCloseTo(0.8, 4);

    const hotGuard = baro.watch({ maxThinkingTokens: 2048 });
    const hot = hotGuard.push(text, 1250);

    expect(hot.probs.commit).toBeGreaterThan(calm.probs.commit);
    expect(hot.action).toBe("commit");
  });

  it("snapshots and restores stream guard state cleanly", () => {
    const a = createStreamGuard({ maxThinkingTokens: 2048 });
    a.push("Wait, actually let me rethink this carefully.", 600);
    const snap = a.snapshot();

    const b = createStreamGuard({ maxThinkingTokens: 2048 });
    b.restore(snap);

    expect(b.inspect().tokensUsed).toBe(600);
    expect(b.inspect().action).toBe(a.inspect().action);
  });
});
