import { describe, expect, it } from "vitest";
import { analyzeMonoCompatibility } from "./MonoCompatibility";

const rate = 8000;
function tone(seconds: number) {
  return Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => i % 2 ? 0.25 : -0.25);
}

describe("mono compatibility cues", () => {
  it("does not invent a stereo pair or a reading for an invalid layout", () => {
    const a = tone(1);
    for (const channels of [[a], [a, a, a], [a, tone(0.5)], [tone(0), tone(0)]]) {
      expect(analyzeMonoCompatibility(channels, rate)).toBeNull();
    }
    expect(analyzeMonoCompatibility([a, a], 0)).toBeNull();
  });

  it("does not flag silence or very quiet out-of-phase noise", () => {
    for (const scale of [0, 0.001]) {
      const left = tone(1).map(x => scale * x);
      expect(analyzeMonoCompatibility([left, left.map(x => -x)], rate)).toEqual({
        status: "below-gate", activeWindows: 0, flaggedWindows: 0, regionCount: 0,
        monoChangeDb: null, lrCorrelation: null, reviewWindows: [],
      });
    }
  });

  it("distinguishes a hard pan and an imbalanced pair from substantial cancellation", () => {
    const left = tone(1);
    const pan = analyzeMonoCompatibility([left, new Float32Array(rate)], rate);
    expect(pan).toMatchObject({ status: "no-warning", monoChangeDb: -3.01, lrCorrelation: null });
    const quietRight = analyzeMonoCompatibility([left, left.map(x => -0.1 * x)], rate);
    expect(quietRight).toMatchObject({ status: "no-warning", lrCorrelation: -1 });
    const louderRight = analyzeMonoCompatibility([left, left.map(x => -0.5 * x)], rate);
    expect(louderRight).toMatchObject({ status: "review", monoChangeDb: -10, regionCount: 1 });
  });

  it("handles short clips and end-aligned windows without dropping the tail", () => {
    for (const seconds of [0.05, 1.07]) {
      const left = tone(seconds);
      const start = Math.max(0, left.length - rate / 5);
      const right = left.map((x, i) => i >= start ? -x : x);
      const result = analyzeMonoCompatibility([left, right], rate);
      expect(result?.reviewWindows).toEqual([
        { startSec: start / rate, endSec: seconds, lrCorrelation: -1, monoChangeDb: -120 },
      ]);
    }
  });

  it("catches a 200 ms drop straddling hops and joins consecutive flagged windows", () => {
    const left = tone(1);
    const right = left.map((x, i) => i >= rate * 0.25 && i < rate * 0.45 ? -x : x);
    expect(analyzeMonoCompatibility([left, right], rate)).toMatchObject({
      activeWindows: 9, flaggedWindows: 2, regionCount: 1,
      reviewWindows: [{ startSec: 0.2, endSec: 0.4, monoChangeDb: -6.02, lrCorrelation: -0.5 }],
    });
  });

  it("keeps only the three strongest distinct cues, earliest first on ties", () => {
    const left = tone(4);
    const right = left.map((x, i) => i % rate < rate / 2 ? x * [-0.5, -1, -0.75, -1][Math.floor(i / rate)] : x);
    const result = analyzeMonoCompatibility([left, right], rate);
    expect(result?.regionCount).toBe(4);
    expect(result?.flaggedWindows).toBe(16);
    expect(result?.reviewWindows.map(w => w.startSec)).toEqual([1, 3, 2]);
  });
});
