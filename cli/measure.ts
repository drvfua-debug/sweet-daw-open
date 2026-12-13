import { openAsBlob } from "node:fs";
import { analyzeFloat32ChannelsLoudness } from "@/audio/analysis/LoudnessAnalyzer";
import { decodePcmWavBytes } from "@/audio/engine/AudioDecode";

export async function measureWav(path: string) {
  const file = await openAsBlob(path);
  const { channels, sampleRate, bitDepth } = decodePcmWavBytes(await file.arrayBuffer());
  const frameCount = channels[0].length;
  if (frameCount === 0) throw new Error("WAV has no complete audio frames.");

  const { integratedLufs, samplePeakDbfs, truePeakDbtp, clippedSampleRatio } = analyzeFloat32ChannelsLoudness(
    channels, sampleRate, { truePeakOversample: 4 },
  );
  const status = samplePeakDbfs === -Infinity ? "silence"
    : Number.isFinite(integratedLufs) && Number.isFinite(samplePeakDbfs) && Number.isFinite(truePeakDbtp) ? "measured"
    : "unknown";
  return {
    method: "sweet-daw-loudness-analyzer",
    approximate: true,
    status,
    sampleRate,
    channels: channels.length,
    bitDepth,
    frameCount,
    durationSec: frameCount / sampleRate,
    integratedLufs: finiteOrNull(integratedLufs),
    samplePeakDbfs: finiteOrNull(samplePeakDbfs),
    truePeakDbtp: finiteOrNull(truePeakDbtp),
    clippedSampleRatio: finiteOrNull(clippedSampleRatio),
  };
}

function finiteOrNull(value: number | null) {
  return Number.isFinite(value) ? value : null;
}

function delta(before: number | null, after: number | null) {
  return before === null || after === null ? null : after - before;
}

export async function compareWavs(beforePath: string, afterPath: string) {
  // Decode one file at a time; keep only the measurements for the first pass.
  const before = await measureWav(beforePath);
  const after = await measureWav(afterPath);
  const loudnessLu = delta(before.integratedLufs, after.integratedLufs);
  const mismatches = (["sampleRate", "channels", "frameCount"] as const)
    .filter(field => before[field] !== after[field]);
  // Trim only the louder side. Matching file geometry does not prove identical content.
  const canMatch = !mismatches.length && before.status === "measured" && after.status === "measured";
  return {
    before: { input: beforePath, savedWav: before },
    after: { input: afterPath, savedWav: after },
    delta: {
      loudnessLu,
      samplePeakDb: delta(before.samplePeakDbfs, after.samplePeakDbfs),
      truePeakDb: delta(before.truePeakDbtp, after.truePeakDbtp),
      clippedSampleRatio: delta(before.clippedSampleRatio, after.clippedSampleRatio),
      durationSec: after.durationSec - before.durationSec,
    },
    mismatches,
    listeningTrimDb: canMatch && loudnessLu !== null
      ? { before: Math.min(0, loudnessLu), after: Math.min(0, -loudnessLu) }
      : null,
  };
}
