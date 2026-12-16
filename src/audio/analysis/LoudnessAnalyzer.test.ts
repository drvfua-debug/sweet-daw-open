import { describe, expect, it } from "vitest";
import { inspectPcmWavFile } from "../engine/StreamingWavSource";
import { encodeWav } from "../export/WavEncoder";
import { analyzeAudioBufferLoudness, analyzeFloat32ChannelsLoudness } from "./LoudnessAnalyzer";

describe("float WAV round-trip", () => {
  it.each(["silence", "near peak", "high-frequency noise"])("preserves stereo PCM and loudness: %s", async (signal) => {
    const sampleRate = 48000;
    // Differentiate seeded noise to emphasize the upper band.
    let state = 7;
    let previous = 0;
    const left = Float32Array.from({ length: sampleRate }, (_, i) => {
      if (signal === "silence") return 0;
      if (signal === "near peak") return 0.998 * Math.sin(2 * Math.PI * 1000 * i / sampleRate);
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const next = state / 2 ** 32;
      const value = (next - previous) * 0.2;
      previous = next;
      return value;
    });
    const channels = [left, left.map((x) => x * 0.5)];
    const before = analyzeFloat32ChannelsLoudness(channels, sampleRate);
    const wav = encodeWav({ channels, sampleRate, bitDepth: "float32" });
    const info = await inspectPcmWavFile(wav);
    if (!info) throw new Error("Unreadable WAV");
    expect(info).toMatchObject({ audioFormat: 3, bitDepth: 32, channelCount: 2, sampleRate, frameCount: sampleRate });

    // Read raw floats: the playback decoder replaces non-finite samples with zero.
    const data = new DataView(await wav.arrayBuffer(), info.dataOffset);
    const restored = channels.map((channel, index) => {
      const samples = Float32Array.from(channel, (_, i) => data.getFloat32(i * info.blockAlign + index * 4, true));
      expect(samples.every(Number.isFinite)).toBe(true);
      expect(samples.every((x, i) => x === channel[i])).toBe(true);
      return samples;
    });
    const after = analyzeFloat32ChannelsLoudness(restored, info.sampleRate);
    expect(after.durationSec).toBe(1);
    expect(after.clippedSampleRatio).toBe(0);
    expect(after).toEqual(before);
    if (signal === "silence") {
      expect(after.integratedLufs).toBeNull();
      expect(after.truePeakDbtp).toBe(-Infinity);
    } else {
      expect([after.integratedLufs, after.samplePeakDbfs, after.truePeakDbtp].every(Number.isFinite)).toBe(true);
    }
  });
});

describe("analyzeAudioBufferLoudness", () => {
  it("handles silence without leaking NaN", () => {
    const analysis = analyzeAudioBufferLoudness(fakeBuffer([new Float32Array(48000)]));

    expect(analysis.integratedLufs).toBeNull();
    expect(analysis.samplePeakDbfs).toBe(-Infinity);
    expect(analysis.truePeakDbtp).toBe(-Infinity);
    expect(analysis.clippedSampleRatio).toBe(0);
    expect(Number.isNaN(analysis.dcOffset)).toBe(false);
  });

  it("reports a -6dBFS sine peak near -6dBFS", () => {
    const sampleRate = 48000;
    const channel = new Float32Array(sampleRate);
    const amp = 10 ** (-6 / 20);
    for (let index = 0; index < channel.length; index += 1) {
      channel[index] = Math.sin((2 * Math.PI * 1000 * index) / sampleRate) * amp;
    }

    const analysis = analyzeAudioBufferLoudness(fakeBuffer([channel], sampleRate));

    expect(analysis.samplePeakDbfs).toBeGreaterThan(-6.2);
    expect(analysis.samplePeakDbfs).toBeLessThan(-5.8);
    expect(analysis.integratedLufs).not.toBeNull();
  });

  it("detects stereo peaks and clipped sample ratio", () => {
    const left = new Float32Array([0, 1, -1, 0.5]);
    const right = new Float32Array([0, 0.25, -0.25, 0.1]);

    const analysis = analyzeAudioBufferLoudness(fakeBuffer([left, right], 4));

    expect(analysis.samplePeakDbfs).toBe(0);
    expect(analysis.truePeakDbtp).toBeGreaterThanOrEqual(0);
    expect(analysis.clippedSampleRatio).toBeGreaterThan(0);
  });

  it("keeps true peak at or above sample peak with streaming oversampling", () => {
    const channel = new Float32Array([0, 0.9, -0.9, 0.9, -0.9, 0]);
    const fast = analyzeAudioBufferLoudness(fakeBuffer([channel], 48000), { quality: "fast" });
    const hq = analyzeAudioBufferLoudness(fakeBuffer([channel], 48000), { quality: "mobile-hq" });

    expect(hq.truePeakDbtp).toBeGreaterThanOrEqual(hq.samplePeakDbfs);
    expect(hq.truePeakDbtp).toBeGreaterThanOrEqual(fast.truePeakDbtp);
  });

  it("analyzes Float32 channels without requiring an AudioBuffer", () => {
    const sampleRate = 48000;
    const left = new Float32Array(sampleRate);
    const right = new Float32Array(sampleRate);
    for (let index = 0; index < sampleRate; index += 1) {
      left[index] = Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.2;
      right[index] = Math.sin((2 * Math.PI * 880 * index) / sampleRate) * 0.18;
    }

    const analysis = analyzeFloat32ChannelsLoudness([left, right], sampleRate, { quality: "offline-best" });

    expect(analysis.durationSec).toBe(1);
    expect(analysis.integratedLufs).not.toBeNull();
    expect(analysis.truePeakDbtp).toBeGreaterThanOrEqual(analysis.samplePeakDbfs);
  });
});

function fakeBuffer(channels: Float32Array[], sampleRate = 48000): AudioBuffer {
  return {
    sampleRate,
    length: channels[0]?.length ?? 0,
    duration: (channels[0]?.length ?? 0) / sampleRate,
    numberOfChannels: channels.length,
    getChannelData: (channel: number) => channels[channel] ?? channels[0] ?? new Float32Array(),
  } as AudioBuffer;
}
