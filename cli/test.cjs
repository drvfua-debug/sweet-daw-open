const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { promisify } = require("node:util");
const { encodeWav } = require("../src/audio/export/WavEncoder.ts");
const { createStoredZip } = require("../src/daw/export/SimpleZip.ts");

const run = promisify(execFile);
const cli = (...args) => run(process.execPath, [join(__dirname, "dist/index.cjs"), ...args]);

function tone(frequency, seconds = 1) {
  const sampleRate = 48000;
  const samples = Float32Array.from({ length: sampleRate * seconds }, (_, frame) =>
    0.1 * Math.sin(2 * Math.PI * frame * frequency / sampleRate));
  return encodeWav({ channels: [samples], sampleRate, bitDepth: "pcm16" });
}

test("imports stems, analyzes the mix, and exports audio and an editable project", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sweet-daw-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stems = join(dir, "song stems.zip");
  const reference = join(dir, "reference.wav");
  const mix = join(dir, "mix.wav");
  const project = join(dir, "project.swtd");
  const zip = await createStoredZip([
    { path: "stems/Vocals.wav", data: tone(440) },
    { path: "stems/2 Bass.wav", data: tone(75) },
    { path: "__MACOSX/._2 Bass.wav", data: "metadata" },
  ]);
  await writeFile(stems, new Uint8Array(await zip.arrayBuffer()));
  await writeFile(reference, new Uint8Array(await tone(900, 2).arrayBuffer()));

  const analysis = JSON.parse((await cli("analyze", stems)).stdout);
  assert.equal(analysis.schemaVersion, 1);
  assert.deepEqual(analysis.imported.map(({ role }) => role), ["bass", "vocal"]);
  assert.ok(Number.isFinite(analysis.mixDoctor.masterReadiness.overall));

  const report = JSON.parse((await cli("finish", stems, "--reference", reference, "-o", mix)).stdout);
  assert.equal(report.aimix.ok, true);
  assert.ok(report.aimix.mixDoctorReport.referenceProfile);
  assert.equal(report.output, mix);
  assert.ok(report.rendered.durationSec > 1 && report.rendered.durationSec < 1.1);
  const wav = await readFile(mix);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.ok(wav.length > 100000);

  const packaged = JSON.parse((await cli("finish", stems, "-o", project)).stdout);
  assert.match(packaged.aimix.status, /sweet-no-reference/);
  const bytes = await readFile(project);
  const magic = "SWEETDAWPKG1\n";
  assert.equal(bytes.toString("utf8", 0, magic.length), magic);
  const manifestSize = Number(bytes.toString("ascii", magic.length, magic.length + 12));
  const manifestStart = magic.length + 13;
  const manifest = JSON.parse(bytes.toString("utf8", manifestStart, manifestStart + manifestSize));
  assert.equal(manifest.assetCount, 2);
  assert.equal(manifest.project.tracks.length, 2);
  assert.ok(manifest.assets.every(({ sha256 }) => /^[a-f0-9]{64}$/.test(sha256)));

  await assert.rejects(cli("finish", stems, "-o", mix), { code: 1, message: /Output already exists/ });
  assert.deepEqual(await readFile(mix), wav);
});

test("rejects invalid arguments and a ZIP without work stems", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sweet-daw-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stems = join(dir, "empty.zip");
  const zip = await createStoredZip([{ path: "README.txt", data: "no stems" }]);
  await writeFile(stems, new Uint8Array(await zip.arrayBuffer()));
  await assert.rejects(cli("analyze", stems, "-o", join(dir, "mix.wav")), { code: 2, stdout: "" });
  await assert.rejects(cli("analyze", stems), { code: 1, stdout: "", message: /supported audio stem/ });
});

test("masters a final WAV to explicit delivery settings and rejects incompatible requests", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sweet-master-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "mix.wav");
  const output = join(dir, "master.wav");
  const original = Buffer.from(await tone(500).arrayBuffer());
  await writeFile(input, original);
  const report = JSON.parse((await cli("master", input, "-o", output, "--profile", "level", "--target-lufs=-16", "--ceiling=-2")).stdout);
  assert.equal(report.mastering.settings.mode, "loudnessOnly");
  assert.equal(report.mastering.targetReport.requestedTargetLufs, -16);
  assert.equal(report.mastering.settings.truePeakCeilingDb, -2);
  assert.ok(report.mastering.after.estimatedTruePeakDb <= -1.99);
  assert.equal((await readFile(output)).readUInt16LE(34), 24);
  assert.deepEqual(await readFile(input), original);
  await assert.rejects(cli("master", input, "-o", output, "--target-lufs=-60"), { code: 2, stdout: "" });
  await assert.rejects(cli("finish", "stems.zip", "-o", "mix.wav", "--preset", "natural"), { code: 2, stdout: "" });
  await assert.rejects(cli("denoise", input, "-o", output, "--strategy", "balanced", "--preset", "natural"), { code: 2, stdout: "" });
  assert.match((await cli("guide")).stdout, /ノイズ/);
});
