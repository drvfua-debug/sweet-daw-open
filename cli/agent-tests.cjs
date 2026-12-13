const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { promisify } = require("node:util");
const { encodeWav } = require("../src/audio/export/WavEncoder.ts");
const { createStoredZip } = require("../src/daw/export/SimpleZip.ts");

const run = promisify(execFile);
const sampleRate = 48000;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "sweet-daw-agent-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function cli(env, ...args) {
  return run(process.execPath, [join(__dirname, "dist/index.cjs"), ...args], {
    env: { ...process.env, ...env },
    timeout: 90000,
  });
}

async function report(env, command, ...args) {
  const { stdout } = await cli(env, command, ...args);
  const data = JSON.parse(stdout);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.command, command);
  return data;
}

async function fails(env, code, diagnostic, ...args) {
  await assert.rejects(cli(env, ...args), { code, stdout: "", stderr: diagnostic });
}

function missingDependencies(dir) {
  return {
    PATH: dir,
    SWEET_DAW_CHROMIUM: join(dir, "missing-chromium"),
    SWEET_DAW_ARTIFACT_CLEANER: join(dir, "missing-cleaner"),
  };
}

function tone(frequency, bitDepth = "pcm24") {
  const samples = Float32Array.from({ length: sampleRate }, (_, frame) =>
    0.1 * Math.sin(2 * Math.PI * frame * frequency / sampleRate));
  return encodeWav({ channels: [samples], sampleRate, bitDepth });
}

async function writeBlob(path, blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  await writeFile(path, bytes);
  return bytes;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function stemArchive(dir) {
  const input = join(dir, "session.zip");
  const bass = Buffer.from(await tone(90).arrayBuffer());
  const archive = await createStoredZip([
    { path: "first/Vocals.wav", data: tone(440) },
    { path: "second/Vocals.wav", data: tone(550) },
    { path: "stems/2 Bass.wav", data: bass },
    { path: "stems/Reference.wav", data: tone(800) },
  ]);
  return { input, sourceHash: sha256(await writeBlob(input, archive)), bassHash: sha256(bass) };
}

async function fakeCleaner(dir) {
  const file = join(dir, "fake cleaner.cjs");
  const log = join(dir, "calls.jsonl");
  await writeFile(log, "");
  await writeFile(file, String.raw`
const { createHash } = require("node:crypto");
const { appendFileSync, copyFileSync, readFileSync, writeFileSync } = require("node:fs");
const [command, input, ...args] = process.argv.slice(2);
if (command === "--version") {
  console.log("0.1.0");
  process.exit(0);
}
if (command !== "repair") throw new Error("Expected a repair request");
const output = args[args.indexOf("--output") + 1];
const source = readFileSync(input);
const inputHash = createHash("sha256").update(source).digest("hex");
appendFileSync(process.env.SWEET_TEST_CLEANER_LOG, JSON.stringify({ input, output, inputHash, args }) + "\n");
if (process.env.SWEET_TEST_LEGACY_CLEANER === "1" && args.includes("--stem-mode")) {
  console.error("Unknown option '--stem-mode'");
  process.exit(2);
}
if (process.env.SWEET_TEST_INVALID_WAV === "1") writeFileSync(output, source.subarray(0, source.length - 3));
else copyFileSync(input, output);
console.log(JSON.stringify({ schemaVersion: 1, command, output, comparison: { before: {}, after: {} } }));
`);
  return {
    env: { SWEET_DAW_ARTIFACT_CLEANER: file, SWEET_TEST_CLEANER_LOG: log },
    calls: async () => (await readFile(log, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line)),
  };
}

test("doctor returns JSON when Chromium and Cleaner are unavailable", async (t) => {
  const dir = await fixture(t);
  const env = missingDependencies(dir);
  const { dependencies, commands } = await report(env, "doctor");
  assert.equal(dependencies.node.available, true);
  assert.equal(dependencies.chromium.available, false);
  assert.equal(dependencies.artifactCleaner.available, false);
  for (const key of ["ffmpeg", "ffprobe"]) assert.equal(typeof dependencies[key].available, "boolean");
  const expectedCommands = {
    check: false, denoise: false, measure: true, compare: true, master: true,
    analyze: false, finish: false, analyzeWithCleaner: false, finishWithCleaner: false,
  };
  for (const [command, available] of Object.entries(expectedCommands)) {
    assert.equal(commands[command], available, command);
  }

  const cleaner = await fakeCleaner(dir);
  const configured = await report({ ...env, ...cleaner.env }, "doctor");
  assert.equal(configured.dependencies.artifactCleaner.available, true);
  assert.equal(configured.dependencies.artifactCleaner.version, "0.1.0");
  assert.deepEqual(await cleaner.calls(), []);
});

test("master reports the delivered 16-bit and 24-bit WAV measured from disk", async (t) => {
  const dir = await fixture(t);
  const env = missingDependencies(dir);
  const input = join(dir, "source mix.wav");
  const original = await writeBlob(input, tone(500));

  for (const bitDepth of [16, 24]) {
    const output = join(dir, `delivered-${bitDepth}.wav`);
    const mastered = await report(env, "master", input, "-o", output, "--bit-depth", String(bitDepth));
    const measured = await report(env, "measure", output);
    const wav = await readFile(output);

    assert.deepEqual(mastered.savedWav, measured.savedWav);
    assert.equal(measured.savedWav.bitDepth, bitDepth);
    assert.equal(wav.readUInt16LE(34), bitDepth);
    assert.equal(measured.savedWav.sampleRate, sampleRate);
    assert.equal(measured.savedWav.channels, 1);
    assert.equal(measured.savedWav.frameCount, sampleRate);
    assert.equal(measured.savedWav.durationSec, 1);
    assert.equal(measured.savedWav.status, "measured");
    assert.equal(measured.savedWav.approximate, true);
    assert.equal(measured.savedWav.method, "sweet-daw-loudness-analyzer");
    for (const key of ["integratedLufs", "samplePeakDbfs", "truePeakDbtp", "clippedSampleRatio"]) {
      assert.ok(Number.isFinite(measured.savedWav[key]), key);
    }
    await fails(env, 1, /Output already exists/, "master", input, "-o", output);
    assert.deepEqual(await readFile(output), wav);
  }
  await fails(env, 1, /Output already exists/, "master", input, "-o", input);
  assert.deepEqual(await readFile(input), original);
});

test("measure reports silence without inventing loudness or peaks", async (t) => {
  const dir = await fixture(t);
  const input = join(dir, "silence.wav");
  await writeBlob(input, tone(0, "pcm16"));

  const { savedWav } = await report(missingDependencies(dir), "measure", input);
  assert.equal(savedWav.status, "silence");
  assert.equal(savedWav.integratedLufs, null);
  assert.equal(savedWav.samplePeakDbfs, null);
  assert.equal(savedWav.truePeakDbtp, null);
  assert.equal(savedWav.clippedSampleRatio, 0);
});

test("compare measures both WAVs locally and only attenuates the louder side for listening", async (t) => {
  const dir = await fixture(t);
  const env = missingDependencies(dir);
  const before = join(dir, "source mix.wav");
  const after = join(dir, "louder.WAV");
  const original = await writeBlob(before, tone(440));
  const louder = Float32Array.from({ length: sampleRate }, (_, i) => 0.2 * Math.sin(2 * Math.PI * i * 440 / sampleRate));
  const delivered = await writeBlob(after, encodeWav({ channels: [louder], sampleRate, bitDepth: "pcm16" }));

  const result = await report(env, "compare", before, after);
  assert.deepEqual(result.before.savedWav, (await report(env, "measure", before)).savedWav);
  assert.deepEqual(result.after.savedWav, (await report(env, "measure", after)).savedWav);
  assert.deepEqual(result.mismatches, []);
  for (const key of ["loudnessLu", "samplePeakDb", "truePeakDb"]) {
    assert.ok(Math.abs(result.delta[key] - 6.02) < 0.02, key);
  }
  assert.equal(result.delta.clippedSampleRatio, 0);
  assert.equal(result.delta.durationSec, 0);
  assert.deepEqual(result.listeningTrimDb, { before: 0, after: -result.delta.loudnessLu });
  const reverse = await report(env, "compare", after, before);
  assert.deepEqual(reverse.listeningTrimDb, { before: -result.delta.loudnessLu, after: 0 });
  assert.deepEqual(await readFile(before), original);
  assert.deepEqual(await readFile(after), delivered);
  assert.deepEqual((await readdir(dir)).sort(), ["louder.WAV", "source mix.wav"]);
});

test("compare withholds trims for silence or different audio geometry and rejects writes", async (t) => {
  const dir = await fixture(t);
  const env = missingDependencies(dir);
  const input = join(dir, "input.wav");
  const other = join(dir, "other.wav");
  await writeBlob(input, tone(440));
  await writeBlob(other, tone(0));
  const silent = await report(env, "compare", input, other);
  assert.equal(silent.after.savedWav.status, "silence");
  assert.equal(silent.delta.loudnessLu, null);
  assert.equal(silent.delta.truePeakDb, null);
  assert.equal(silent.delta.samplePeakDb, null);
  assert.equal(silent.listeningTrimDb, null);

  const channel = Float32Array.from({ length: 44100 }, (_, i) => 0.2 * Math.sin(2 * Math.PI * i * 440 / 44100));
  await writeBlob(other, encodeWav({ channels: [channel, channel], sampleRate: 44100, bitDepth: "pcm16" }));
  const mismatch = await report(env, "compare", input, other);
  assert.equal(mismatch.after.savedWav.status, "measured");
  assert.deepEqual(mismatch.mismatches, ["sampleRate", "channels", "frameCount"]);
  assert.equal(mismatch.listeningTrimDb, null);
  await fails(env, 2, /two WAV/, "compare", input);
  await fails(env, 2, /two WAV/, "compare", input, other, input);
  await fails(env, 2, /two WAV/, "compare", input, "file.mp3");
  await fails(env, 2, /Unsupported option/, "compare", input, other, "-o", "out.wav");
  await fails(env, 1, /ENOENT/, "compare", input, join(dir, "missing.wav"));
});

test("rejects repeated output flags and empty, ambiguous, or non-work stem selectors", async (t) => {
  const dir = await fixture(t);
  const env = missingDependencies(dir);
  const output = join(dir, "duplicate.wav");
  await fails(env, 2, /output/i, "master", join(dir, "missing.wav"), "-o", output, "--output", output);
  await fails(env, 2, /clean-stem/i, "analyze", join(dir, "missing.zip"), "--clean-stem=");
  assert.deepEqual(await readdir(dir), []);

  const cleaner = await fakeCleaner(dir);
  const { input, sourceHash } = await stemArchive(dir);
  for (const name of ["Vocals.wav", "2 bass.wav", "Reference.wav"]) {
    await fails(cleaner.env, 1, /clean-stem/i, "analyze", input, "--clean-stem", name);
  }
  assert.deepEqual(await cleaner.calls(), []);
  assert.equal(sha256(await readFile(input)), sourceHash);
});

test("denoise fails with no output when Cleaner is missing", async (t) => {
  const dir = await fixture(t);
  const input = join(dir, "source.wav");
  const output = join(dir, "cleaned.wav");
  const original = await writeBlob(input, tone(400));

  await fails(missingDependencies(dir), 1, /artifact.cleaner|SWEET_DAW_ARTIFACT_CLEANER/i, "denoise", input, "-o", output);
  assert.deepEqual(await readdir(dir), ["source.wav"]);
  assert.deepEqual(await readFile(input), original);
});

test("denoise publishes a validated WAV and reports its final path", async (t) => {
  const dir = await fixture(t);
  const cleaner = await fakeCleaner(dir);
  const input = join(dir, "source.wav");
  const output = join(dir, "cleaned.wav");
  const original = await writeBlob(input, tone(450));

  const cleaned = await report(cleaner.env, "denoise", input, "-o", output);
  assert.equal(cleaned.output, output);
  assert.equal(cleaned.artifactCleaner.output, output);
  assert.deepEqual(cleaned.savedWav, (await report(cleaner.env, "measure", output)).savedWav);
  assert.deepEqual(await readFile(output), original);
  assert.deepEqual(await readFile(input), original);

  const calls = await cleaner.calls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, input);
  assert.ok(!calls[0].args.includes("--stem-mode"));
  assert.notEqual(calls[0].output, output);
  await assert.rejects(readFile(calls[0].output), { code: "ENOENT" });

  await fails(cleaner.env, 1, /Output already exists/, "denoise", input, "-o", output);
  assert.equal((await cleaner.calls()).length, 1);
  assert.deepEqual(await readFile(output), original);
});

test("denoise rejects an invalid WAV from a Cleaner reporting success", async (t) => {
  const dir = await fixture(t);
  const cleaner = await fakeCleaner(dir);
  const input = join(dir, "source.wav");
  const output = join(dir, "unpublished.wav");
  const original = await writeBlob(input, tone(550));

  await fails({ ...cleaner.env, SWEET_TEST_INVALID_WAV: "1" }, 1, /WAV/i, "denoise", input, "-o", output);
  assert.deepEqual((await readdir(dir)).sort(), ["calls.jsonl", "fake cleaner.cjs", "source.wav"]);
  assert.equal((await cleaner.calls()).length, 1);
  assert.deepEqual(await readFile(input), original);
});

test("ZIP/browser: simulated Drive file handoff, selected stem repair, measured WAV delivery", async (t) => {
  const dir = await fixture(t);
  const cleaner = await fakeCleaner(dir);
  const { input, sourceHash, bassHash } = await stemArchive(dir);
  // Simulate host-side binary materialization and upload with local copies.
  // This does not call a cloud API or require credentials in CI.
  const downloaded = join(dir, "downloaded.zip");
  await copyFile(input, downloaded);
  assert.equal(sha256(await readFile(downloaded)), sourceHash);
  const output = join(dir, "finished.wav");

  const finished = await report(cleaner.env, "finish", downloaded, "--clean-stem", "2 Bass.wav", "-o", output);
  assert.equal(finished.aimix.ok, true);
  assert.deepEqual(finished.artifactCleaner.map(({ name }) => name), ["2 Bass.wav"]);
  assert.ok(finished.imported.some(({ name, role }) => name === "Reference.wav" && role === "reference"));
  assert.deepEqual(finished.savedWav, (await report(cleaner.env, "measure", output)).savedWav);
  const calls = await cleaner.calls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].inputHash, bassHash);
  assert.ok(calls[0].args.includes("--stem-mode"));
  assert.equal(calls[0].args[calls[0].args.indexOf("--bit-depth") + 1], "24");
  assert.equal(sha256(await readFile(input)), sourceHash);
  assert.equal(sha256(await readFile(downloaded)), sourceHash);
  const deliveredDir = join(dir, "simulated-private-drive");
  await mkdir(deliveredDir);
  const delivered = join(deliveredDir, "finished.wav");
  await copyFile(output, delivered);
  assert.equal(sha256(await readFile(delivered)), sha256(await readFile(output)));
  assert.deepEqual((await report(cleaner.env, "measure", delivered)).savedWav, finished.savedWav);

  const legacyOutput = join(dir, "old-cleaner.wav");
  await fails({ ...cleaner.env, SWEET_TEST_LEGACY_CLEANER: "1" }, 1, /Update suno-artifact-cleaner.*--stem-mode/,
    "finish", input, "--clean-stem", "2 Bass.wav", "-o", legacyOutput);
  await assert.rejects(readFile(legacyOutput), { code: "ENOENT" });
});

test("master keeps the saved True Peak within the ceiling and preserves stereo balance", async (t) => {
  const dir = await fixture(t);
  const input = join(dir, "asymmetric.wav");
  const left = Float32Array.from({ length: sampleRate }, (_, i) => {
    const level = i < sampleRate / 2 ? 0.56 : 0.91;
    return level * Math.sin(2 * Math.PI * 440 * i / sampleRate);
  });
  const right = left.map((sample) => sample * 0.3);
  await writeBlob(input, encodeWav({ channels: [left, right], sampleRate, bitDepth: "pcm24" }));

  function balance([l, r], start, end) {
    let leftPower = 0;
    let rightPower = 0;
    for (let i = start; i < end; i++) {
      leftPower += l[i] ** 2;
      rightPower += r[i] ** 2;
    }
    return 10 * Math.log10(leftPower / rightPower);
  }

  for (const profile of ["light", "loud"]) {
    const output = join(dir, `${profile}.wav`);
    const mastered = await report({}, "master", input, "--profile", profile, "--target-lufs=-8", "--ceiling=-3", "-o", output);
    assert.ok(mastered.savedWav.truePeakDbtp <= -3);
    assert.ok(Number.isFinite(mastered.mastering.targetReport.plrDb));
    const wav = await readFile(output);
    assert.equal(wav.readUInt16LE(34), 24);
    assert.equal(wav.toString("ascii", 36, 40), "data");
    const channels = [0, 1].map((channel) => Float32Array.from({ length: wav.readUInt32LE(40) / 6 },
      (_, i) => wav.readIntLE(44 + i * 6 + channel * 3, 3) / 0x800000));
    for (const [start, end] of [[4800, 21600], [28800, 45600]]) {
      const difference = balance(channels, start, end) - balance([left, right], start, end);
      assert.ok(Math.abs(difference) < 1, `${profile} changed L/R balance by ${difference.toFixed(2)} dB`);
    }
  }
});

test("falls back to an exclusive copy only when hard links are unavailable", async (t) => {
  const dir = await fixture(t);
  const input = join(dir, "source.wav");
  const preload = join(dir, "mock-link.cjs");
  const output = join(dir, "master.wav");
  await writeBlob(input, tone(450));
  await writeFile(preload, `
    const fs = require("node:fs/promises");
    fs.link = async (_, output) => {
      if (process.env.SWEET_TEST_CREATE_OUTPUT === "1") await fs.writeFile(output, "keep", { flag: "wx" });
      throw Object.assign(new Error("Mock link failure"), { code: process.env.SWEET_TEST_LINK_ERROR });
    };
  `);
  const args = ["--require", preload, join(__dirname, "dist/index.cjs"), "master", input, "-o", output];
  for (const code of ["EXDEV", "ENOTSUP"]) {
    const env = { ...process.env, SWEET_TEST_LINK_ERROR: code };
    const { stdout } = await run(process.execPath, args, { env });
    assert.equal(JSON.parse(stdout).output, output);
    assert.equal((await readFile(output)).toString("ascii", 0, 4), "RIFF");
    await rm(output);
    await assert.rejects(run(process.execPath, args, { env: { ...env, SWEET_TEST_CREATE_OUTPUT: "1" } }),
      { code: 1, stdout: "", stderr: /Output already exists/ });
    assert.equal(await readFile(output, "utf8"), "keep");
    await rm(output);
  }
  await assert.rejects(run(process.execPath, args, {
    env: { ...process.env, SWEET_TEST_LINK_ERROR: "EACCES" },
  }), { code: 1, stdout: "", stderr: /Mock link failure/ });
  assert.deepEqual((await readdir(dir)).sort(), ["mock-link.cjs", "source.wav"]);
});
