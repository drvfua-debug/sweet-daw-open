import { openAsBlob } from "node:fs";
import { decodePcmWavBytes } from "@/audio/engine/AudioDecode";
import { encodeWav } from "@/audio/export/WavEncoder";
import { processSingleFileMastering, resolveSingleFileMasteringSettings } from "@/daw/mastering/singleFileMastering";

export const profiles = { level: "loudnessOnly", light: "lightMaster", loud: "loudRelease" } as const;
export type MasterOptions = {
  profile: keyof typeof profiles;
  targetLufs?: number;
  ceiling?: number;
  bitDepth: "pcm16" | "pcm24";
};

export async function masterWav(path: string, options: MasterOptions) {
  const input = await openAsBlob(path);
  const { channels, sampleRate } = decodePcmWavBytes(await input.arrayBuffer());
  if (channels.length > 2 || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error("Master requires a mono or stereo PCM/float WAV at 8–192 kHz.");
  }
  const settings = resolveSingleFileMasteringSettings(profiles[options.profile], {
    targetLufs: options.targetLufs,
    truePeakCeilingDb: options.ceiling,
  });
  const { channels: mastered, ...metrics } = processSingleFileMastering(channels, sampleRate, settings, { copyInput: false });
  const wav = encodeWav({ channels: mastered, sampleRate, bitDepth: options.bitDepth, dither: options.bitDepth === "pcm16" });
  return { wav, report: { profile: options.profile, settings, bitDepth: options.bitDepth, ...metrics } };
}
