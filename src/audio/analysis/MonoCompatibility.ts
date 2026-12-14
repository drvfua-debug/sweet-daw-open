// Listening cues, not an automatic pass/fail gate or a request to change the mix.
const GATE_DBFS = -60;
const REVIEW_DB = -6;
const MAX_CUES = 3;

type Cue = {
  startSec: number;
  endSec: number;
  monoChangeDb: number;
  lrCorrelation: number | null;
};

function measure(left: Float32Array, right: Float32Array, start: number, end: number) {
  let ll = 0, rr = 0, lr = 0, mono = 0;
  for (let i = start; i < end; i++) {
    const l = left[i], r = right[i];
    const mid = (l + r) * 0.5;
    ll += l * l;
    rr += r * r;
    lr += l * r;
    mono += mid * mid;
  }
  const stereo = (ll + rr) * 0.5;
  // Compare mean channel power to the actual (L+R)/2 fold. A silent side
  // costs ~3 dB, not a cancellation. Direct mid power stays stable near a null.
  return {
    stereoPower: stereo / (end - start),
    monoChangeDb: stereo > 0 ? 10 * Math.log10(Math.max(1e-12, mono / stereo)) : null,
    lrCorrelation: ll && rr ? Math.max(-1, Math.min(1, lr / Math.sqrt(ll * rr))) : null,
  };
}

function round(value: number | null) {
  return value === null ? null : Math.round(value * 100) / 100;
}

/** Read-only scan of decoded stereo samples. No downmix buffer or per-song window list. */
export function analyzeMonoCompatibility(channels: readonly Float32Array[], sampleRate: number) {
  if (channels.length !== 2 || !Number.isFinite(sampleRate) || sampleRate <= 0) return null;
  const [left, right] = channels;
  const frames = left.length;
  if (!frames || frames !== right.length) return null;

  const size = Math.min(frames, Math.max(1, Math.round(0.2 * sampleRate)));
  const hop = Math.max(1, Math.floor(size / 2));
  const minPower = 10 ** (GATE_DBFS / 10);
  let activeWindows = 0, flaggedWindows = 0, regionCount = 0;
  const cues: Cue[] = [];
  let current: Cue | null = null;
  function finishRegion() {
    if (!current) return;
    regionCount++;
    cues.push(current);
    cues.sort((a, b) => a.monoChangeDb - b.monoChangeDb || a.startSec - b.startSec);
    if (cues.length > MAX_CUES) cues.pop();
    current = null;
  }

  // Anchor the final window at the end rather than judging a few trailing samples.
  for (let start = 0; ; start = Math.min(start + hop, frames - size)) {
    const end = start + size;
    const { stereoPower, monoChangeDb, lrCorrelation } = measure(left, right, start, end);
    const active = stereoPower >= minPower;
    if (active) activeWindows++;
    if (active && monoChangeDb !== null && monoChangeDb <= REVIEW_DB) {
      flaggedWindows++;
      if (!current || monoChangeDb < current.monoChangeDb) {
        current = { startSec: start / sampleRate, endSec: end / sampleRate, monoChangeDb, lrCorrelation };
      }
    } else {
      finishRegion();
    }
    if (end === frames) break;
  }
  finishRegion();
  const whole = activeWindows ? measure(left, right, 0, frames) : null;
  return {
    status: !activeWindows ? "below-gate" : flaggedWindows ? "review" : "no-warning",
    monoChangeDb: round(whole?.monoChangeDb ?? null),
    lrCorrelation: round(whole?.lrCorrelation ?? null),
    activeWindows, flaggedWindows, regionCount,
    reviewWindows: cues.map(cue => ({
      ...cue, monoChangeDb: round(cue.monoChangeDb), lrCorrelation: round(cue.lrCorrelation),
    })),
  };
}
