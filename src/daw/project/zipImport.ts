import { computeCrc32 } from "../export/SimpleZip";

const AUDIO_EXTENSIONS = new Set(["wav", "mp3", "m4a", "aac", "aif", "aiff", "flac", "ogg"]);

export type ZipAudioEntry = {
  name: string;
  file: File;
  compressedSize: number;
  uncompressedSize: number;
};

type CentralDirectoryEntry = {
  name: string;
  compressionMethod: number;
  crc32: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

export type ZipAudioLimits = {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
};

export function isZipFile(file: File) {
  return /\.zip$/i.test(file.name) || file.type === "application/zip" || file.type === "application/x-zip-compressed";
}

export function isIgnoredAudioImportEntryName(name: string) {
  const normalized = name.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  const baseName = parts[parts.length - 1] ?? "";
  return (
    !baseName ||
    normalized.endsWith("/") ||
    parts.includes("__MACOSX") ||
    baseName.startsWith("._") ||
    baseName === ".DS_Store" ||
    baseName === "Thumbs.db"
  );
}

export async function expandAudioFilesFromZip(file: File, limits?: ZipAudioLimits): Promise<ZipAudioEntry[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const centralDirectoryOffset = findCentralDirectoryOffset(view);
  const totalEntries = view.getUint16(centralDirectoryOffset + 10, true);
  let cursor = view.getUint32(centralDirectoryOffset + 16, true);
  let totalAudioBytes = 0;
  const audioEntries: CentralDirectoryEntry[] = [];

  for (let index = 0; index < totalEntries; index += 1) {
    const entry = readCentralDirectoryEntry(bytes, view, cursor);
    cursor = entry.nextCursor;

    if (!isSupportedAudioEntry(entry.entry.name)) continue;
    audioEntries.push(entry.entry);
    totalAudioBytes += entry.entry.uncompressedSize;
    if (limits && (audioEntries.length > limits.maxFiles ||
        entry.entry.uncompressedSize > limits.maxFileBytes || totalAudioBytes > limits.maxTotalBytes)) {
      throw new Error("ZIP exceeds the audio import limits.");
    }
  }

  const entries: ZipAudioEntry[] = [];
  for (const entry of audioEntries) {
    const blob = await readZipEntryBlob(bytes, view, entry);
    const safeName = sanitizeZipEntryName(entry.name);
    entries.push({
      name: safeName,
      file: new File([blob], safeName, { type: getMimeTypeForName(safeName) }),
      compressedSize: entry.compressedSize,
      uncompressedSize: entry.uncompressedSize,
    });
  }

  return entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

async function readZipEntryBlob(bytes: Uint8Array<ArrayBuffer>, view: DataView, entry: CentralDirectoryEntry) {
  const localOffset = entry.localHeaderOffset;
  if (view.getUint32(localOffset, true) !== 0x04034b50) {
    throw new Error(`Invalid ZIP local header for ${entry.name}`);
  }

  if ((entry.flags | view.getUint16(localOffset + 6, true)) & 1) {
    throw new Error(`Encrypted ZIP audio is not supported: ${entry.name}`);
  }
  const fileNameLength = view.getUint16(localOffset + 26, true);
  const extraLength = view.getUint16(localOffset + 28, true);
  const dataStart = localOffset + 30 + fileNameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.byteLength) throw new Error(`Incomplete ZIP data for ${entry.name}`);
  const compressed = bytes.subarray(dataStart, dataEnd);

  if (entry.compressionMethod === 0) {
    if (compressed.byteLength !== entry.uncompressedSize) {
      throw new Error(`Invalid ZIP size for ${entry.name}`);
    }
    verifyChecksum(entry, computeCrc32(compressed));
    return new Blob([compressed], { type: getMimeTypeForName(entry.name) });
  }

  if (entry.compressionMethod === 8) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser cannot decompress deflated ZIP files.");
    }
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    let crc32 = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > entry.uncompressedSize) {
          await reader.cancel();
          throw new Error(`Invalid ZIP size for ${entry.name}`);
        }
        crc32 = computeCrc32(value, crc32);
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (size !== entry.uncompressedSize) throw new Error(`Invalid ZIP size for ${entry.name}`);
    verifyChecksum(entry, crc32);
    return new Blob(chunks, { type: getMimeTypeForName(entry.name) });
  }

  throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod} for ${entry.name}`);
}

function verifyChecksum(entry: CentralDirectoryEntry, actual: number) {
  if (actual !== entry.crc32) throw new Error(`ZIP checksum mismatch for ${entry.name}`);
}

function readCentralDirectoryEntry(bytes: Uint8Array, view: DataView, cursor: number) {
  if (view.getUint32(cursor, true) !== 0x02014b50) {
    throw new Error("Invalid ZIP central directory.");
  }

  const compressionMethod = view.getUint16(cursor + 10, true);
  const compressedSize = view.getUint32(cursor + 20, true);
  const uncompressedSize = view.getUint32(cursor + 24, true);
  const fileNameLength = view.getUint16(cursor + 28, true);
  const extraLength = view.getUint16(cursor + 30, true);
  const commentLength = view.getUint16(cursor + 32, true);
  const localHeaderOffset = view.getUint32(cursor + 42, true);
  const nameBytes = bytes.slice(cursor + 46, cursor + 46 + fileNameLength);
  const name = new TextDecoder().decode(nameBytes);
  const nextCursor = cursor + 46 + fileNameLength + extraLength + commentLength;

  return {
    entry: {
      name,
      compressionMethod,
      crc32: view.getUint32(cursor + 16, true),
      flags: view.getUint16(cursor + 8, true),
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    },
    nextCursor,
  };
}

function findCentralDirectoryOffset(view: DataView) {
  const minOffset = Math.max(0, view.byteLength - 0xffff - 22);
  for (let offset = view.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50 &&
        offset + 22 + view.getUint16(offset + 20, true) === view.byteLength) return offset;
  }
  throw new Error("ZIP central directory was not found.");
}

function isSupportedAudioEntry(name: string) {
  if (isIgnoredAudioImportEntryName(name)) return false;
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  return AUDIO_EXTENSIONS.has(extension);
}

function sanitizeZipEntryName(name: string) {
  const normalized = name.replace(/\\/g, "/");
  return normalized.split("/").filter(Boolean).pop() || "audio.wav";
}

function getMimeTypeForName(name: string) {
  const extension = name.split(".").pop()?.toLowerCase();
  if (extension === "wav") return "audio/wav";
  if (extension === "mp3") return "audio/mpeg";
  if (extension === "m4a" || extension === "aac") return "audio/mp4";
  if (extension === "aif" || extension === "aiff") return "audio/aiff";
  if (extension === "flac") return "audio/flac";
  if (extension === "ogg") return "audio/ogg";
  return "audio/*";
}
