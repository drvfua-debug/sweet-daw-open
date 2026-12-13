const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, rm, readFile, writeFile, link, readdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { optimize, assess, options, OptimizeUsageError } = require('./agent-optimize.cjs');

const baseline = { method: 'sweet-daw-loudness-analyzer', approximate: true, status: 'measured', sampleRate: 48000, channels: 2, frameCount: 48000, bitDepth: 24, integratedLufs: -18, truePeakDbtp: -5, samplePeakDbfs: -5.1, clippedSampleRatio: 0 };
const candidate = { ...baseline, integratedLufs: -14, truePeakDbtp: -1, samplePeakDbfs: -1.1 };
const mastering = { limiterGainReductionDb: 0.2, targetReport: { passed: true, minPlrDb: 9.8 }, warnings: [] };
const policy = { target: -14, ceiling: -1, bitDepth: 24 };

async function fixture(t, transform = () => ({}), zip = false) {
  const dir = await mkdtemp(join(tmpdir(), 'sweet-daw-optimize-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, zip ? 'source.zip' : 'source.wav');
  const output = join(dir, 'finished.wav');
  await writeFile(input, 'original');
  const calls = [], saved = new Map();
  const runner = async args => {
    calls.push(args);
    const [command, path] = args;
    const changes = await transform(args, calls);
    const report = { schemaVersion: 1, command };
    if (command === 'analyze') return { ...report, imported: [{ name: 'Vocals.wav', role: 'vocal' }, { name: 'Reference.wav', role: 'reference' }], mixDoctor: { stemScores: [{ trackId: 'v', role: 'vocal' }, { trackId: 'r', role: 'reference' }] }, ...changes };
    if (command === 'finish') {
      await writeFile(args[args.indexOf('-o') + 1], 'mix');
      return { ...report, aimix: { ok: true }, ...changes };
    }
    if (command === 'master') {
      const target = args[args.indexOf('-o') + 1];
      const measured = changes.savedWav ?? candidate;
      await writeFile(target, args.join('|'));
      saved.set(target, measured);
      return { ...report, mastering, savedWav: measured, ...changes };
    }
    assert.equal(command, 'measure');
    return { ...report, savedWav: saved.get(path) ?? baseline, ...changes };
  };
  return { dir, input, output, calls, runner, run: (...args) => optimize([input, '-o', output, ...args], runner, link) };
}

test('strict options and no implicit loud or repair', () => {
  assert.deepEqual(options(['mix.wav', '-o', 'new.wav']).profiles, ['level', 'light']);
  for (const args of [['--profiles', 'light,loud,loud'], ['--ceiling=-0.5'], ['--clean-stem', 'vocals'], ['--output', 'other.wav'], ['--target-lufs=NaN']]) assert.throws(() => options(['mix.wav', '-o', 'new.wav', ...args]), OptimizeUsageError);
});

test('gates reject clipping, peak, loudness, changed format, dynamics, missing metrics and unsafe engine', () => {
  assert.equal(assess(baseline, candidate, mastering, policy).accepted, true);
  for (const [change, reason] of [[{ clippedSampleRatio: 0.01 }, 'CLIPPING'], [{ truePeakDbtp: -0.8 }, 'TRUE_PEAK'], [{ integratedLufs: -12 }, 'LOUDNESS_TARGET'], [{ frameCount: 1 }, 'FORMAT_CHANGED'], [{ truePeakDbtp: -6 }, 'DYNAMICS'], [{ truePeakDbtp: null }, 'UNMEASURABLE']]) assert.ok(assess(baseline, { ...candidate, ...change }, mastering, policy).reasons.includes(reason));
  assert.ok(assess(baseline, candidate, { ...mastering, limiterGainReductionDb: 4 }, policy).reasons.includes('LIMITER_BUDGET'));
  assert.ok(assess(baseline, candidate, { ...mastering, targetReport: { passed: false, minPlrDb: 9.8 } }, policy).reasons.includes('ENGINE_GUARD'));
});

test('selects lower limiter stress, remeasures candidates, preserves source and only publishes winner', async t => {
  const f = await fixture(t, args => args[0] === 'master' && args.includes('level') ? { mastering: { ...mastering, limiterGainReductionDb: 1 } } : {});
  const r = await f.run();
  assert.equal(r.status, 'COMPLETE');
  assert.equal(r.winner, 2);
  assert.equal(r.candidates.length, 2);
  assert.equal(f.calls.filter(a => a[0] === 'measure').length, 3);
  assert.equal(f.calls.filter(a => a[0] === 'master').every(a => a[1] === f.input), true);
  assert.match(await readFile(f.output, 'utf8'), /--profile\|light/);
  assert.equal(await readFile(f.input, 'utf8'), 'original');
  assert.deepEqual((await readdir(f.dir)).sort(), ['finished.wav', 'source.wav']);
  await assert.rejects(f.run(), /already exists/);
});

test('peak-only failure retries once with a tighter internal ceiling', async t => {
  const f = await fixture(t, args => args[0] === 'master' && args.includes('--ceiling=-1') ? { savedWav: { ...candidate, truePeakDbtp: -0.9 } } : {});
  const r = await f.run();
  assert.equal(r.status, 'COMPLETE');
  assert.equal(r.candidates.length, 3);
  assert.equal(r.candidates[2].appliedCeilingDbtp, -1.25);
  assert.equal(r.requested.targetLufs, -14);
});

test('all unsafe candidates and silent input never publish', async t => {
  const f = await fixture(t, args => args[0] === 'master' ? { savedWav: { ...candidate, clippedSampleRatio: 0.01 } } : {});
  const r = await f.run();
  assert.equal(r.status, 'FAILED');
  assert.equal(r.reason, 'NO_SAFE_CANDIDATE');
  assert.equal(r.candidates.length, 2);
  assert.deepEqual(await readdir(f.dir), ['source.wav']);
  const silent = await fixture(t, args => args[0] === 'measure' ? { savedWav: { ...baseline, status: 'silence', integratedLufs: null } } : {});
  assert.equal((await silent.run()).reason, 'UNMEASURABLE_SOURCE');
  assert.equal(silent.calls.length, 1);
});

test('ZIP diagnosis before one mix, exact selected repair and independent work-stem review tasks', async t => {
  const f = await fixture(t, () => ({}), true);
  const r = await f.run('--clean-stem', 'Vocals.wav');
  assert.equal(r.status, 'COMPLETE');
  assert.deepEqual(f.calls.map(a => a[0]), ['analyze', 'finish', 'measure', 'master', 'measure', 'master', 'measure']);
  assert.ok(!f.calls[0].includes('--clean-stem'));
  assert.ok(f.calls[1].includes('Vocals.wav'));
  assert.equal(r.stemReviewTasks.length, 1);
  assert.equal(r.diagnosis.previewMaxSeconds, 60);
  assert.equal(f.calls.filter(a => a[0] === 'master').every(a => a[1] === f.calls[1].at(-1)), true);
  assert.equal(await readFile(f.input, 'utf8'), 'original');
});

test('rejects reference repair, source mutation, mismatched independent measurements and schema', async t => {
  const zip = await fixture(t, () => ({}), true);
  await assert.rejects(zip.run('--clean-stem', 'Reference.wav'), /exactly one work stem/);
  assert.equal(zip.calls.length, 1);
  let input;
  const changed = await fixture(t, async args => { if (args[0] === 'master') await writeFile(input, 'changed'); return {}; });
  input = changed.input;
  await assert.rejects(changed.run(), /Input changed/);
  assert.deepEqual(await readdir(changed.dir), ['source.wav']);
  const mismatch = await fixture(t, args => args[0] === 'measure' && args[1].includes('candidate-') ? { savedWav: { ...candidate, integratedLufs: -13 } } : {});
  await assert.rejects(mismatch.run(), /Independent measurement disagrees/);
  assert.deepEqual(await readdir(mismatch.dir), ['source.wav']);
  const invalid = await fixture(t, () => ({ schemaVersion: 2 }));
  await assert.rejects(invalid.run(), /Unexpected measure report/);
});
