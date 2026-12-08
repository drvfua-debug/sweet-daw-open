import { describe, expect, it } from "vitest";
import { createStoredZip } from "../export/SimpleZip";
import { expandAudioFilesFromZip, isIgnoredAudioImportEntryName } from "./zipImport";

describe("isIgnoredAudioImportEntryName", () => {
  it("ignores AppleDouble and OS metadata files before audio import", () => {
    expect(isIgnoredAudioImportEntryName("._2 Drums.wav")).toBe(true);
    expect(isIgnoredAudioImportEntryName("__MACOSX/._2 Drums.wav")).toBe(true);
    expect(isIgnoredAudioImportEntryName("stems/.DS_Store")).toBe(true);
    expect(isIgnoredAudioImportEntryName("stems/2 Drums.wav")).toBe(false);
  });
});

describe("ZIP audio integrity and capacity", () => {
  const limits = { maxFiles: 2, maxFileBytes: 8, maxTotalBytes: 10 };
  async function archive() {
    const zip = await createStoredZip([
      { path: "bass.wav", data: "abcde" },
      { path: "voice.wav", data: "fghij" },
    ]);
    return new File([zip], "stems.zip");
  }

  it("accepts an archive exactly at the audio limits", async () => {
    const files = await expandAudioFilesFromZip(await archive(), limits);
    expect(await Promise.all(files.map(({ file }) => file.text()))).toEqual(["abcde", "fghij"]);
  });

  it.each([
    { ...limits, maxFiles: 1 },
    { ...limits, maxFileBytes: 4 },
    { ...limits, maxTotalBytes: 9 },
  ])("rejects an archive over its import budget %o", async (budget) => {
    await expect(expandAudioFilesFromZip(await archive(), budget)).rejects.toThrow(/import limits/);
  });

  it("rejects damaged audio even when its stored length is unchanged", async () => {
    const bytes = new Uint8Array(await (await archive()).arrayBuffer());
    const offset = 30 + "bass.wav".length;
    bytes[offset] ^= 1;
    await expect(expandAudioFilesFromZip(new File([bytes], "damaged.zip"), limits)).rejects.toThrow(/checksum mismatch/);
  });
});
