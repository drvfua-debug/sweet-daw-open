const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { lstat, mkdtemp, rm, statfs } = require('node:fs/promises');
const { dirname, extname, join, resolve } = require('node:path');
const { parseArgs, isDeepStrictEqual } = require('node:util');

class OptimizeUsageError extends Error {}
const MiB = 1024 ** 2;
const help = `sweet-daw optimize <mix.wav|stems.zip> -o <new.wav>
  [--target-lufs=-14] [--ceiling=-1] [--profiles level,light]
  [--bit-depth 24] [--reference <audio>] [--clean-stem <exact-name> ...]
Compare at most three explicitly permitted profiles and one bounded peak-margin retry.
No output is published unless the saved WAV passes the numeric safety gates.
`;

function options(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return null;
  const fail = message => { throw new OptimizeUsageError(message); };
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, tokens: true, options: {
      output: { type: 'string', short: 'o' }, 'target-lufs': { type: 'string' },
      ceiling: { type: 'string' }, profiles: { type: 'string' }, 'bit-depth': { type: 'string' },
      reference: { type: 'string' }, 'clean-stem': { type: 'string', multiple: true },
    } });
  } catch (error) { fail(error.message); }
  const { values: v, positionals: p, tokens } = parsed;
  const seen = new Set();
  for (const t of tokens) if (t.kind === 'option' && t.name !== 'clean-stem') {
    if (seen.has(t.name)) fail(`Specify --${t.name} only once.`);
    seen.add(t.name);
  }
  if (p.length !== 1 || !['.wav', '.zip'].includes(extname(p[0]).toLowerCase())) fail('Specify one local WAV or ZIP input.');
  if (!v.output || extname(v.output).toLowerCase() !== '.wav') fail('Specify -o <new.wav>.');
  const zip = extname(p[0]).toLowerCase() === '.zip';
  const selected = v['clean-stem'] ?? [];
  if (selected.some(n => !n.trim()) || new Set(selected).size !== selected.length || selected.length > 12) fail('Specify at most 12 distinct nonempty --clean-stem names.');
  if ((!zip && (v.reference !== undefined || selected.length)) || (v.reference !== undefined && !v.reference.trim())) fail('Reference and stem repair require a ZIP.');
  const profiles = (v.profiles ?? 'level,light').split(',');
  if (profiles.some(p => !['level', 'light', 'loud'].includes(p)) || new Set(profiles).size !== profiles.length) fail('Use distinct comma-separated profiles: level,light,loud.');
  const num = (key, def, min, max) => {
    const raw = v[key] ?? String(def), n = Number(raw);
    if (!raw.trim() || !Number.isFinite(n) || n < min || n > max) fail(`--${key} must be between ${min} and ${max}.`);
    return n;
  };
  const bitDepth = v['bit-depth'] ?? '24';
  if (!['16', '24'].includes(bitDepth)) fail('--bit-depth must be 16 or 24.');
  return { input: resolve(p[0]), output: resolve(v.output), zip, selected, profiles, bitDepth: Number(bitDepth),
    reference: v.reference ? resolve(v.reference) : undefined, target: num('target-lufs', -14, -24, -6), ceiling: num('ceiling', -1, -6, -1) };
}

async function identity(path, limit) {
  const info = await lstat(path);
  if (!info.isFile() || info.size < 1 || info.size > limit) throw new Error('Expected a nonempty regular file within the supported size limit.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const after = await lstat(path);
  if (!after.isFile() || info.ino !== after.ino || info.size !== after.size || info.mtimeMs !== after.mtimeMs) throw new Error('File changed while hashing.');
  return { bytes: info.size, sha256: hash.digest('hex') };
}
const same = (a, b) => a.bytes === b.bytes && a.sha256 === b.sha256;
const metricKeys = ['integratedLufs', 'samplePeakDbfs', 'truePeakDbtp', 'clippedSampleRatio'];
function measured(m) {
  return m?.status === 'measured' && m.method === 'sweet-daw-loudness-analyzer' && m.approximate === true && metricKeys.every(k => Number.isFinite(m[k])) &&
    Number.isInteger(m.sampleRate) && m.sampleRate >= 8000 && m.sampleRate <= 192000 &&
    [1, 2].includes(m.channels) && Number.isSafeInteger(m.frameCount) && m.frameCount > 0 &&
    m.clippedSampleRatio >= 0 && m.clippedSampleRatio <= 1;
}
function assess(base, saved, mastering, policy) {
  const reasons = [];
  if (!measured(saved)) return { reasons: ['UNMEASURABLE'], accepted: false };
  const plr = saved.truePeakDbtp - saved.integratedLufs;
  const plrLoss = Math.max(0, base.truePeakDbtp - base.integratedLufs - plr);
  const targetError = Math.abs(saved.integratedLufs - policy.target);
  const limiter = mastering?.limiterGainReductionDb;
  const engine = mastering?.targetReport;
  const warnings = mastering?.warnings;
  if (base.sampleRate !== saved.sampleRate || base.channels !== saved.channels || base.frameCount !== saved.frameCount || saved.bitDepth !== policy.bitDepth) reasons.push('FORMAT_CHANGED');
  if (saved.clippedSampleRatio !== 0 || saved.samplePeakDbfs >= 0) reasons.push('CLIPPING');
  if (saved.truePeakDbtp > policy.ceiling + 0.000001) reasons.push('TRUE_PEAK');
  if (targetError > 0.75) reasons.push('LOUDNESS_TARGET');
  if (!Number.isFinite(limiter) || limiter < 0 || limiter > 3) reasons.push('LIMITER_BUDGET');
  if (plrLoss > 3 || !Number.isFinite(engine?.minPlrDb) || plr < engine.minPlrDb) reasons.push('DYNAMICS');
  if (engine?.passed !== true || !Array.isArray(warnings) || warnings.some(w => typeof w !== 'string' || /invalid (audio metric|samples)|duration or channel count changed/i.test(w))) reasons.push('ENGINE_GUARD');
  return { accepted: reasons.length === 0, reasons, plrDb: plr, plrLossDb: plrLoss, targetErrorLu: targetError,
    limiterGainReductionDb: limiter ?? null, warningCount: Array.isArray(warnings) ? warnings.length : null };
}
function compare(a, b) {
  return a.quality.limiterGainReductionDb - b.quality.limiterGainReductionDb ||
    a.quality.plrLossDb - b.quality.plrLossDb || a.quality.warningCount - b.quality.warningCount ||
    a.quality.targetErrorLu - b.quality.targetErrorLu || a.attempt - b.attempt;
}

// The runner is the existing CLI, injected for offline tests. No shell, model API or credentials.
async function optimize(args, runner, publish) {
  const policy = options(args);
  if (!policy) return { help };
  const { input, output, zip, reference, selected, profiles, bitDepth, target, ceiling } = policy;
  if (await lstat(output).catch(e => { if (e.code === 'ENOENT') return null; throw e; })) throw new Error('Output already exists.');
  const source = await identity(input, (zip ? 900 : 250) * MiB);
  const ref = reference ? await identity(reference, 250 * MiB) : null;
  const checkOriginals = async () => {
    if (!same(source, await identity(input, (zip ? 900 : 250) * MiB)) || (ref && !same(ref, await identity(reference, 250 * MiB)))) throw new Error('Input changed during optimization; no candidate may be published.');
  };
  const run = async (command, ...argv) => {
    const r = await runner([command, ...argv]);
    if (r?.schemaVersion !== 1 || r.command !== command) throw new Error(`Unexpected ${command} report.`);
    return r;
  };
  const temp = await mkdtemp(join(dirname(output), '.sweet-daw-optimize-'));
  const candidates = [];
  const report = { command: 'optimize', status: 'FAILED', input, source, reference: ref, requested: { targetLufs: target, ceilingDbtp: ceiling, bitDepth, profiles, maxAttempts: profiles.length + 1, loudnessToleranceLu: 0.75, maxLimiterGrDb: 3, maxPlrLossDb: 3 }, candidates, listening: 'NOT_EXECUTED', selection: 'numeric safety, not perceptual quality' };
  try {
    let mix = input;
    if (zip) {
      const refArgs = reference ? ['--reference', reference] : [];
      const diagnosis = await run('analyze', input, ...refArgs);
      if (!Array.isArray(diagnosis.imported) || !Array.isArray(diagnosis.mixDoctor?.stemScores)) throw new Error('Invalid stem diagnosis.');
      const stems = diagnosis.imported.filter(s => s.role !== 'reference');
      for (const name of selected) if (stems.filter(s => s.name === name).length !== 1) throw new Error('Selected stem must match exactly one work stem.');
      report.stemReviewTasks = diagnosis.mixDoctor.stemScores.filter(s => s.role !== 'reference').map(score => ({ score, features: diagnosis.mixDoctor.stemFeatureReports?.find(f => f.trackId === score.trackId) ?? null }));
      report.diagnosis = { imported: diagnosis.imported, summary: diagnosis.mixDoctor.summary, masterReadiness: diagnosis.mixDoctor.masterReadiness, rendered: diagnosis.rendered, warnings: diagnosis.warnings, previewMaxSeconds: 60 };
      mix = join(temp, 'mix.wav');
      const finished = await run('finish', input, ...refArgs, ...selected.flatMap(n => ['--clean-stem', n]), '-o', mix);
      const aimix = finished.aimix;
      report.mix = { imported: finished.imported, aimix: { ok: aimix?.ok, status: aimix?.status, decisions: aimix?.decisions, beforeMetrics: aimix?.beforeMetrics, afterMetrics: aimix?.afterMetrics, vocalClarityGate: aimix?.vocalClarityGate }, warnings: finished.warnings, artifactCleaner: finished.artifactCleaner, savedWav: finished.savedWav };
      if (aimix?.ok !== true) throw new Error('Mix did not pass AIMIX.');
      if (aimix.vocalClarityGate?.passed === false) { await checkOriginals(); return { ...report, reason: 'MIX_GUARD' }; }
    }
    await checkOriginals();
    const mixIdentity = await identity(mix, 250 * MiB);
    const base = (await run('measure', mix)).savedWav;
    report.baseline = base;
    if (!measured(base)) { await checkOriginals(); return { ...report, reason: 'UNMEASURABLE_SOURCE' }; }
    // Sequential renders bound memory. Space estimate includes retained candidates and encode staging.
    const free = await statfs(temp, { bigint: true });
    const estimate = BigInt(base.frameCount) * BigInt(base.channels) * BigInt(bitDepth / 8) + 4096n;
    if (free.bavail * free.bsize < estimate * BigInt(profiles.length + 3)) throw new Error('Insufficient temporary disk space for bounded candidates.');
    const attempt = async (profile, appliedCeiling) => {
      const path = join(temp, `candidate-${candidates.length + 1}.wav`);
      const master = await run('master', mix, '-o', path, '--profile', profile, `--target-lufs=${target}`, `--ceiling=${appliedCeiling}`, '--bit-depth', String(bitDepth));
      const saved = (await run('measure', path)).savedWav;
      if (!isDeepStrictEqual(saved, master.savedWav)) throw new Error('Independent measurement disagrees with master report.');
      const quality = assess(base, saved, master.mastering, policy);
      const file = await identity(path, 900 * MiB);
      const candidate = { attempt: candidates.length + 1, profile, appliedCeilingDbtp: appliedCeiling, savedWav: saved, quality, file, warnings: master.mastering?.warnings ?? [] };
      candidates.push(candidate);
      return candidate;
    };
    for (const profile of profiles) await attempt(profile, ceiling);
    // One retry only, same source and target; never silently relax delivery criteria.
    if (!candidates.some(c => c.quality.accepted) && ceiling > -6) {
      const peakOnly = candidates.find(c => c.quality.reasons.length === 1 && c.quality.reasons[0] === 'TRUE_PEAK');
      if (peakOnly) await attempt(peakOnly.profile, Math.max(-6, ceiling - 0.25));
    }
    await checkOriginals();
    if (!same(mixIdentity, await identity(mix, 250 * MiB))) throw new Error('Mix changed during optimization.');
    const winner = candidates.filter(c => c.quality.accepted).sort(compare)[0];
    if (!winner) return { ...report, reason: 'NO_SAFE_CANDIDATE' };
    const path = join(temp, `candidate-${winner.attempt}.wav`);
    if (!same(winner.file, await identity(path, 900 * MiB))) throw new Error('Candidate changed before publication.');
    await publish(path, output);
    if (!same(winner.file, await identity(output, 900 * MiB))) throw new Error('Published file verification failed; inspect output before use.');
    return { ...report, status: 'COMPLETE', output, winner: winner.attempt, savedWav: winner.savedWav, outputIdentity: winner.file };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

module.exports = { optimize, assess, options, OptimizeUsageError };
