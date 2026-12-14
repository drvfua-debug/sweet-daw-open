import { openAsBlob } from "node:fs";
import { analyzeFloat32ChannelsLoudness } from "@/audio/analysis/LoudnessAnalyzer";
import { analyzeMonoCompatibility } from "@/audio/analysis/MonoCompatibility";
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
    monoCompatibility: analyzeMonoCompatibility(channels, sampleRate),
  };
}

function finiteOrNull(value: number | null) {
  return Number.isFinite(value) ? value : null;
}
