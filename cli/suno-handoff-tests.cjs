// Local handoff regression: no Suno account, remote URL, or download credits.
// The host calls the connector; this suite verifies the resulting file-to-CLI path.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

const entry = join(__dirname, "dist/index.cjs");
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "sweet-daw-suno-handoff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source.wav");
  const rate = 48000, frames = rate * 2, bytes = frames * 4;
  const wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + bytes, 4);
  wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 4, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(bytes, 40);
  for (let i = 0; i < frames; i++) {
    const envelope = Math.min(1, i / 480, (frames - 1 - i) / 480);
    for (let c = 0; c < 2; c++) {
      const sample = envelope * (0.12 * Math.sin(2 * Math.PI * 440 * i / rate) + 0.04 * Math.sin(2 * Math.PI * (880 + c * 220) * i / rate));
      wav.writeInt16LE(Math.round(sample * 32767), 44 + i * 4 + c * 2);
    }
  }
  writeFileSync(source, wav, { flag: "wx" });
  return { dir, source, originalHash: hash(source) };
}

function invoke(env, ...args) {
  return execFileSync(process.execPath, [entry, ...args], {
    env: { ...process.env, ...env }, encoding: "utf8", timeout: 60000,
    maxBuffer: 16 * 1024 ** 2, stdio: ["ignore", "pipe", "pipe"],
  });
}

function report(env, command, ...args) {
  const data = JSON.parse(invoke(env, command, ...args));
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.command, command);
  return data;
}

test("packaged agent guide includes the optional Suno handoff and credit gate", () => {
  const guide = invoke({}, "guide");
  for (const phrase of ["audio_download", "requires_credit", "confirm: true", "source.wav", "master --profile level", "ステム ZIP", "BLOCKED"]) {
    assert.ok(guide.includes(phrase), `missing workflow instruction: ${phrase}`);
  }
});

test("downloaded WAV handoff: level-only, independent measurement, original preserved", t => {
  const { dir, source, originalHash } = fixture(t);
  const env = { SWEET_DAW_ARTIFACT_CLEANER: join(dir, "missing-cleaner"), SWEET_DAW_CHROMIUM: join(dir, "missing-chromium") };
  const output = join(dir, "master.wav");
  const before = report(env, "measure", source);
  assert.equal(before.savedWav.status, "measured");
  const mastered = report(env, "master", source, "--profile", "level", "--target-lufs=-16", "--ceiling=-1.5", "--bit-depth", "24", "-o", output);
  const after = report(env, "measure", output);
  assert.equal(mastered.output, output);
  assert.deepEqual(mastered.savedWav, after.savedWav);
  assert.equal(after.savedWav.status, "measured");
  assert.equal(after.savedWav.bitDepth, 24);
  assert.equal(after.savedWav.frameCount, before.savedWav.frameCount);
  assert.equal(after.savedWav.channels, before.savedWav.channels);
  assert.equal(after.savedWav.sampleRate, before.savedWav.sampleRate);
  assert.equal(hash(source), originalHash);
  const outputHash = hash(output);
  assert.throws(() => invoke(env, "master", source, "-o", output), /Output already exists/);
  assert.equal(hash(output), outputHash);
  assert.deepEqual(readdirSync(dir).sort(), ["master.wav", "source.wav"]);
});

test("downloaded WAV handoff: check, requested repair, master, re-measure", t => {
  const { dir, source, originalHash } = fixture(t);
  const cleaner = join(dir, "cleaner.cjs"), log = join(dir, "calls.jsonl");
  const cleaned = join(dir, "cleaned.wav"), output = join(dir, "master.wav");
  writeFileSync(cleaner, String.raw`
const fs = require("node:fs");
const [command, input, ...args] = process.argv.slice(2);
fs.appendFileSync(process.env.SWEET_TEST_LOG, JSON.stringify({ command, input, args }) + "\n");
if (command === "check") console.log(JSON.stringify({ schemaVersion: 1, command }));
else if (command === "repair") {
  const output = args[args.indexOf("--output") + 1];
  fs.copyFileSync(input, output, fs.constants.COPYFILE_EXCL);
  console.log(JSON.stringify({ schemaVersion: 1, command, output, comparison: { before: {}, after: {} } }));
} else process.exitCode = 2;
`);
  const env = { SWEET_DAW_ARTIFACT_CLEANER: cleaner, SWEET_TEST_LOG: log, SWEET_DAW_CHROMIUM: join(dir, "missing-chromium") };
  report(env, "check", source);
  const repaired = report(env, "denoise", source, "--strategy", "conservative", "-o", cleaned);
  assert.equal(repaired.output, cleaned);
  assert.deepEqual(repaired.savedWav, report(env, "measure", cleaned).savedWav);
  const mastered = report(env, "master", cleaned, "--profile", "light", "-o", output);
  assert.deepEqual(mastered.savedWav, report(env, "measure", output).savedWav);
  assert.equal(hash(source), originalHash);
  assert.equal(hash(cleaned), originalHash); // Stub intentionally copies; no DSP-quality claim.
  const calls = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(calls.map(call => call.command), ["check", "repair"]);
  assert.ok(calls.every(call => call.input === source));
  assert.ok(calls[1].args.includes("conservative"));
});

test("invalid downloaded WAV cannot be mastered", t => {
  const { dir, source } = fixture(t);
  writeFileSync(source, "not audio");
  const originalHash = hash(source), output = join(dir, "master.wav");
  assert.throws(() => invoke({}, "measure", source), /WAV/i);
  assert.throws(() => invoke({}, "master", source, "-o", output), /WAV/i);
  assert.equal(existsSync(output), false);
  assert.equal(hash(source), originalHash);
});

test("packaged guide covers Google Drive raw transfer, capacity and private verified delivery", () => {
  const guide = invoke({}, "guide");
  for (const phrase of ["Google Drive の大容量ステム ZIP", "download_raw_file=true", "include_base64=false", "900 MiB", "250 MiB", "analyzeWithCleaner", "finishWithCleaner", "parent_folder_id", "SHA-256", "BLOCKED", "原音"]) {
    assert.ok(guide.includes(phrase), `missing Drive handoff instruction: ${phrase}`);
  }
});
