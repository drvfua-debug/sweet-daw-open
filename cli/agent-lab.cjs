'use strict';
const { createHash } = require('node:crypto');
const { createReadStream, constants } = require('node:fs');
const { lstat, mkdir, mkdtemp, readFile, writeFile, copyFile, rm, statfs } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify, parseArgs, isDeepStrictEqual } = require('node:util');
const { resolve, dirname, join, extname } = require('node:path');
const runFile = promisify(execFile);
const MiB = 1024 ** 2, LIMIT = 250 * MiB, JSON_LIMIT = MiB;
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const hash = x => createHash('sha256').update(x).digest('hex');
const inRange = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
class LabUsageError extends Error {}
const fail = s => { throw new LabUsageError(s); };
function exact(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).sort().join(',') !== keys.slice().sort().join(',')) fail('Unexpected JSON fields.');
}
function shortText(x) { return typeof x === 'string' && x.trim().length > 0 && x.length <= 500; }
function recipeOf(doc) {
  // A learning proposal is never automatically activated; --recipe is explicit opt-in.
  if (doc?.kind === 'expert-recipe' && doc?.status === 'PROPOSAL' && doc?.schemaVersion === 1 && doc?.automaticActivation === false) doc = doc.recipe;
  exact(doc, ['schemaVersion', 'steps']);
  if (doc.schemaVersion !== 1 || !Array.isArray(doc.steps) || doc.steps.length < 1 || doc.steps.length > 6) fail('Recipe requires 1–6 steps, schemaVersion 1.');
  let boost = 0;
  const steps = doc.steps.map(s => {
    if (s?.type === 'gain') {
      exact(s, ['type', 'db']); if (!inRange(s.db, -6, 3)) fail('Gain must be -6 to +3 dB.');
      boost += Math.max(0, s.db); return { type: s.type, db: s.db };
    }
    if (s?.type === 'highpass' || s?.type === 'lowpass') {
      exact(s, ['type', 'hz']); if (!inRange(s.hz, s.type === 'highpass' ? 15 : 6000, s.type === 'highpass' ? 120 : 20000)) fail('Cutoff out of range.');
      return { type: s.type, hz: s.hz };
    }
    if (s?.type === 'eq') {
      exact(s, ['type', 'hz', 'q', 'db']); if (!inRange(s.hz, 30, 18000) || !inRange(s.q, 0.3, 8) || !inRange(s.db, -6, 3)) fail('EQ out of range.');
      boost += Math.max(0, s.db); return { type: s.type, hz: s.hz, q: s.q, db: s.db };
    }
    fail('Only gain, highpass, lowpass and eq are supported.');
  });
  if (boost > 6) fail('Combined positive gain budget exceeds 6 dB.');
  return { schemaVersion: 1, steps };
}
function filterOf(recipe, rate) {
  return recipe.steps.map(s => {
    if (s.hz !== undefined && s.hz >= rate * 0.48) fail('Filter exceeds safe Nyquist margin.');
    if (s.type === 'gain') return 'volume=' + s.db + 'dB';
    if (s.type === 'eq') return 'equalizer=f=' + s.hz + ':t=q:w=' + s.q + ':g=' + s.db + ':r=f64';
    return s.type + '=f=' + s.hz + ':p=2:r=f64';
  }).join(',');
}
async function identity(path, limit = LIMIT) {
  const a = await lstat(path);
  if (!a.isFile() || a.size < 1 || a.size > limit) throw Error('Expected a bounded nonempty regular file.');
  const h = createHash('sha256');
  for await (const b of createReadStream(path)) h.update(b);
  const z = await lstat(path);
  if (!z.isFile() || z.ino !== a.ino || z.size !== a.size || z.mtimeMs !== a.mtimeMs) throw Error('File changed while hashing.');
  return { bytes: a.size, sha256: h.digest('hex') };
}
async function unchanged(path, id, limit = LIMIT) {
  if (!isDeepStrictEqual(await identity(path, limit), id)) throw Error('File identity changed.');
}
async function json(path) {
  const id = await identity(path, JSON_LIMIT), bytes = await readFile(path);
  if (hash(bytes) !== id.sha256) throw Error('JSON changed while reading.');
  return { data: JSON.parse(bytes.toString('utf8')), id };
}
function wav(p) { if (typeof p !== 'string' || extname(p).toLowerCase() !== '.wav') fail('Specify a local .wav path.'); return resolve(p); }
function parse(args) {
  const [mode, ...rest] = args;
  if (!mode || ['--help', '-h'].includes(mode)) return null;
  if (!['expert', 'research', 'learn'].includes(mode)) fail('Use lab expert, research or learn.');
  let p;
  try { p = parseArgs({ args: rest, tokens: true, allowPositionals: true, options: {
    out: { type: 'string', short: 'o' }, recipe: { type: 'string' }, candidate: { type: 'string' }, provenance: { type: 'string' },
    'target-lufs': { type: 'string' }, ceiling: { type: 'string' }, profiles: { type: 'string' }, review: { type: 'string' },
  } }); } catch (e) { fail(e.message); }
  const v = p.values, seen = new Set(), allowed = mode === 'learn' ? ['out', 'review'] : ['out', 'target-lufs', 'ceiling', 'profiles', ...(mode === 'expert' ? ['recipe'] : ['candidate', 'provenance'])];
  for (const t of p.tokens) if (t.kind === 'option') { if (seen.has(t.name) || !allowed.includes(t.name)) fail('Duplicate or unsupported option: ' + t.name); seen.add(t.name); }
  if (!v.out?.trim()) fail('Specify a new output path with --out.');
  if (mode === 'learn') {
    if (p.positionals.length !== 2 || !v.review?.trim() || extname(v.out) !== '.json') fail('learn needs two experiment directories, --review and new .json output.');
    return { mode, dirs: p.positionals.map(x => resolve(x)), review: resolve(v.review), out: resolve(v.out) };
  }
  if (p.positionals.length !== 1) fail('Specify one original WAV.');
  const target = Number(v['target-lufs'] ?? '-14'), ceiling = Number(v.ceiling ?? '-1');
  const profiles = (v.profiles ?? 'level,light').split(',');
  if (!inRange(target, -24, -6) || !inRange(ceiling, -6, -1) || !profiles.length || profiles.some(x => !['level', 'light', 'loud'].includes(x)) || new Set(profiles).size !== profiles.length) fail('Invalid delivery settings.');
  const common = { mode, source: wav(p.positionals[0]), out: resolve(v.out), target, ceiling, profiles };
  if (mode === 'expert' && v.recipe?.trim()) return { ...common, recipe: resolve(v.recipe) };
  if (mode === 'research' && v.candidate && v.provenance?.trim()) return { ...common, candidate: wav(v.candidate), provenance: resolve(v.provenance) };
  fail('Missing recipe or candidate/provenance.');
}
const help = `sweet-daw lab expert source.wav --recipe recipe.json --out new-directory [--target-lufs=-14] [--ceiling=-1] [--profiles level,light]
sweet-daw lab research source.wav --candidate final.wav --provenance provenance.json --out new-directory [same delivery options]
sweet-daw lab learn experiment1 experiment2 --review review.json --out proposal.json
Expert/Research require local FFmpeg. Research accepts rendered audio only; it never runs submitted code. Learning produces a proposal, not a release or automatic preset.
`;
async function ff(args, encoding = 'utf8') {
  return runFile('ffmpeg', ['-nostdin', '-hide_banner', '-xerror', ...args], { encoding, timeout: 600000, maxBuffer: 4 * MiB, windowsHide: true, killSignal: 'SIGKILL' });
}
const inputArgs = p => ['-protocol_whitelist', 'file', '-f', 'wav', '-i', p, '-map', '0:a:0'];
async function independent(path) {
  const { stderr } = await ff(['-nostats', ...inputArgs(path), '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-']);
  const m = stderr.match(/\{\s*"input_i"[\s\S]*?\}/g)?.at(-1);
  if (!m) throw Error('Independent FFmpeg measurement missing.');
  const j = JSON.parse(m), integratedLufs = Number(j.input_i), truePeakDbtp = Number(j.input_tp);
  if (!Number.isFinite(integratedLufs) || !Number.isFinite(truePeakDbtp)) throw Error('Independent measurement unavailable.');
  return { method: 'ffmpeg-loudnorm-input', integratedLufs, truePeakDbtp };
}
async function excerpt(path, sec, duration, channels) {
  const { stdout } = await ff(['-v', 'error', '-ss', String(sec), ...inputArgs(path), '-t', String(duration), '-ar', '12000', '-ac', String(channels), '-c:a', 'pcm_f32le', '-f', 'f32le', '-'], 'buffer');
  return stdout;
}
function windowMetrics(a, b, channels) {
  if (a.length !== b.length || a.length < channels * 4 * 100 || a.length % (channels * 4)) return null;
  const aa = Array(channels).fill(0), bb = aa.slice(), ab = aa.slice();
  let am = 0, as = 0, bm = 0, bs = 0;
  for (let i = 0; i < a.length; i += channels * 4) {
    for (let c = 0; c < channels; c++) {
      const x = a.readFloatLE(i + c * 4), y = b.readFloatLE(i + c * 4);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      aa[c] += x*x; bb[c] += y*y; ab[c] += x*y;
    }
    if (channels === 2) {
      const l = a.readFloatLE(i), r = a.readFloatLE(i+4), u = b.readFloatLE(i), v = b.readFloatLE(i+4);
      am += (l+r)**2; as += (l-r)**2; bm += (u+v)**2; bs += (u-v)**2;
    }
  }
  const active = aa.map((x, c) => x / (a.length / (4*channels)) > 1e-8 ? c : -1).filter(c => c >= 0);
  if (!active.length) return { silent: true };
  const similarity = Math.min(...active.map(c => bb[c] > 1e-10 ? ab[c] / Math.sqrt(aa[c]*bb[c]) : 0));
  const side = (m, s) => 10 * Math.log10(Math.max(s, 1e-12) / Math.max(m, 1e-12));
  const sourceSideDb = channels === 2 ? side(am, as) : null, candidateSideDb = channels === 2 ? side(bm, bs) : null;
  const sideChangeDb = sourceSideDb !== null && sourceSideDb > -35 ? Math.abs(candidateSideDb - sourceSideDb) : null;
  return { similarity, sourceSideDb, candidateSideDb, sideChangeDb };
}
async function coherence(source, candidate, m) {
  const duration = m.frameCount / m.sampleRate, size = Math.min(1, duration * 0.5);
  if (size < 0.1) return { pass: false, windows: [], reason: 'TOO_SHORT' };
  const windows = [];
  for (const at of [0.1, 0.5, 0.9]) {
    const sec = (duration-size)*at;
    const a = await excerpt(source, sec, size, m.channels), b = await excerpt(candidate, sec, size, m.channels);
    windows.push(windowMetrics(a, b, m.channels));
  }
  const active = windows.filter(w => w && !w.silent);
  return { pass: windows.every(Boolean) && active.length > 0 && active.every(w => w.similarity >= 0.70 && (w.sideChangeDb === null || w.sideChangeDb <= 6)), windows, scope: 'three downsampled excerpts; not full-song alignment or listening' };
}
function measured(m) {
  return m?.status === 'measured' && m.method === 'sweet-daw-loudness-analyzer' && m.approximate === true && [m.integratedLufs, m.truePeakDbtp, m.samplePeakDbfs, m.clippedSampleRatio].every(Number.isFinite) && inRange(m.sampleRate, 8000, 192000) && Number.isInteger(m.sampleRate) && [1,2].includes(m.channels) && Number.isSafeInteger(m.frameCount) && m.frameCount > 0 && inRange(m.clippedSampleRatio, 0, 1);
}
const sameFormat = (a,b) => a.sampleRate === b.sampleRate && a.channels === b.channels && a.frameCount === b.frameCount;
const plr = m => m.truePeakDbtp - m.integratedLufs;
function gates(source, saved, independentMeter, policy) {
  if (!measured(source) || !measured(saved) || !Number.isFinite(independentMeter?.integratedLufs) || !Number.isFinite(independentMeter?.truePeakDbtp) || !inRange(policy?.target,-24,-6) || !inRange(policy?.ceiling,-6,-1)) return ['UNMEASURABLE'];
  const reasons = [];
  if (!sameFormat(source, saved) || saved.bitDepth !== 24) reasons.push('FORMAT');
  if (saved.clippedSampleRatio !== 0 || saved.samplePeakDbfs >= 0) reasons.push('CLIPPING');
  if (Math.abs(saved.integratedLufs-policy.target) > 0.75 || saved.truePeakDbtp > policy.ceiling) reasons.push('SWEET_DAW_TARGET');
  if (plr(source)-plr(saved) > 3) reasons.push('PLR_LOSS');
  if (Math.abs(independentMeter.integratedLufs-policy.target) > 0.75 || independentMeter.truePeakDbtp > policy.ceiling) reasons.push('INDEPENDENT_TARGET');
  if (Math.abs(independentMeter.integratedLufs-saved.integratedLufs) > 1 || Math.abs(independentMeter.truePeakDbtp-saved.truePeakDbtp) > 0.5) reasons.push('METER_DISAGREEMENT');
  return reasons;
}
function provenanceOf(p, source, candidate) {
  exact(p, ['schemaVersion','sourceSha256','candidateSha256','codeSha256','method','toolVersion']);
  if (p.schemaVersion !== 1 || p.sourceSha256 !== source.sha256 || p.candidateSha256 !== candidate.sha256 || !hex(p.codeSha256) || !shortText(p.method) || !shortText(p.toolVersion)) fail('Invalid or mismatched research provenance.');
  return p;
}
async function experiment(p, runner) {
  if (await lstat(p.out).catch(e => { if (e.code === 'ENOENT') return null; throw e; })) throw Error('Experiment output already exists.');
  const source = await identity(p.source), run = async (cmd, ...args) => {
    const r = await runner([cmd, ...args]); if (r?.schemaVersion !== 1 || r.command !== cmd) throw Error('Unexpected ' + cmd + ' report.'); return r;
  };
  const measure = async path => (await run('measure', path)).savedWav;
  const original = await measure(p.source);
  if (!measured(original)) throw Error('Unmeasurable source.');
  const recipe = p.mode === 'expert' ? recipeOf((await json(p.recipe)).data) : null;
  const filter = recipe ? filterOf(recipe, original.sampleRate) : null;
  const external = p.mode === 'research' ? await identity(p.candidate) : null;
  const provenance = external ? provenanceOf((await json(p.provenance)).data, source, external) : null;
  const version = (await runFile('ffmpeg',['-version'],{timeout:5000,maxBuffer:MiB})).stdout.split('\n')[0];
  const temp = await mkdtemp(join(dirname(p.out), '.sweet-daw-lab-'));
  const policy = { target: p.target, ceiling: p.ceiling, profiles: p.profiles };
  const report = { schemaVersion: 1, command: 'lab', mode: p.mode, status: 'FAILED', source, original, policy, ffmpeg: version, recipe, recipeSha256: recipe ? hash(JSON.stringify(recipe)) : null, provenance, listening: 'NOT_EXECUTED', automaticActivation: false };
  try {
    const space = await statfs(temp, {bigint:true});
    if (space.bavail*space.bsize < BigInt(original.frameCount)*BigInt(original.channels)*40n + 8n*BigInt(MiB)) throw Error('Insufficient experiment disk space.');
    const standardPath = join(temp,'standard.wav'), candidatePath = join(temp,'candidate.wav');
    const finish = async (input, output) => run('optimize', input, '-o', output, '--profiles', p.profiles.join(','), '--target-lufs='+p.target, '--ceiling='+p.ceiling, '--bit-depth','24');
    const standard = await finish(p.source, standardPath);
    if (standard.status !== 'COMPLETE') return { ...report, reason: 'STANDARD_FAILED', standardReasons: standard.candidates?.map(c => c.quality?.reasons) };
    if (recipe) {
      const raw = join(temp,'expert.wav');
      await ff(['-v','error','-n',...inputArgs(p.source),'-af',filter,'-map_metadata','-1','-c:a','pcm_f32le',raw]);
      await identity(raw);
      const beforeMaster = await measure(raw), independentRaw = await independent(raw);
      if (!measured(beforeMaster) || !sameFormat(original,beforeMaster) || beforeMaster.clippedSampleRatio !== 0 || independentRaw.truePeakDbtp >= 0) return { ...report, reason:'EXPERT_INTERMEDIATE_UNSAFE' };
      const result = await finish(raw,candidatePath);
      if (result.status !== 'COMPLETE') return { ...report, reason:'EXPERT_MASTER_FAILED', candidateReasons: result.candidates?.map(c => c.quality?.reasons) };
    } else { await copyFile(p.candidate,candidatePath,constants.COPYFILE_EXCL); await unchanged(candidatePath,external); }
    const base = await measure(standardPath), candidate = await measure(candidatePath);
    if (!measured(base) || !measured(candidate)) return { ...report, reason:'UNMEASURABLE_OUTPUT' };
    const independentBase = await independent(standardPath), independentCandidate = await independent(candidatePath);
    const baseReasons = gates(original,base,independentBase,policy), candidateReasons = gates(original,candidate,independentCandidate,policy);
    if (plr(base)-plr(candidate)>3) candidateReasons.push('PLR_VS_STANDARD');
    const wave = sameFormat(original,candidate) ? await coherence(p.source,candidatePath,original) : {pass:false,windows:[]};
    if (!wave.pass) candidateReasons.push('CONTENT_OR_STEREO_CHANGE');
    const common = Math.min(independentBase.integratedLufs,independentCandidate.integratedLufs);
    const baseId = await identity(standardPath), candidateId = await identity(candidatePath);
    report.standard = { file:baseId, savedWav:base, independent:independentBase, reasons:baseReasons, playbackGainDb:common-independentBase.integratedLufs };
    report.candidate = { file:candidateId, savedWav:candidate, independent:independentCandidate, reasons:candidateReasons, playbackGainDb:common-independentCandidate.integratedLufs };
    report.coherence = wave;
    await unchanged(p.source,source); if (external) await unchanged(p.candidate,external);
    if (baseReasons.length || candidateReasons.length) return { ...report, reason:'QUALITY_GATE' };
    await mkdir(p.out); // Exclusive new experiment directory, never replace an existing run.
    const a = join(p.out,'standard.wav'), b = join(p.out,'candidate.wav');
    await copyFile(standardPath,a,constants.COPYFILE_EXCL); await unchanged(a,baseId);
    await copyFile(candidatePath,b,constants.COPYFILE_EXCL); await unchanged(b,candidateId);
    report.status = 'REVIEW_REQUIRED';
    await writeFile(join(p.out,'report.json'), JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    return { ...report, outputDirectory:p.out };
  } finally { await rm(temp,{recursive:true,force:true}); }
}
async function learn(p, runner) {
  const { data: review } = await json(p.review);
  exact(review,['schemaVersion','decisions']);
  if (review.schemaVersion !== 1 || !Array.isArray(review.decisions) || review.decisions.length !== 2) fail('Two explicit listening decisions required.');
  const evidence = [], seen = new Set(); let key, kind, recipe, provenance, policy, ffmpeg;
  for (const dir of p.dirs) {
    const {data:r,id} = await json(join(dir,'report.json'));
    const decision = review.decisions.find(d => d?.reportSha256 === id.sha256);
    exact(decision,['reportSha256','preferred','levelMatched','rationale']);
    if (decision.preferred !== 'candidate' || decision.levelMatched !== true || !shortText(decision.rationale)) fail('Candidate preference after level-matched listening must be supplied by reviewer.');
    if (r.schemaVersion !== 1 || r.command !== 'lab' || r.status !== 'REVIEW_REQUIRED' || !hex(r.source?.sha256) || seen.has(r.source.sha256) || !['expert','research'].includes(r.mode) || r.coherence?.pass !== true || !Array.isArray(r.standard?.reasons) || r.standard.reasons.length || !Array.isArray(r.candidate?.reasons) || r.candidate.reasons.length) fail('Need two distinct successful experiments.');
    if (r.standard.file?.sha256 === r.candidate.file?.sha256) fail('Identical output is not evidence of improvement.');
    seen.add(r.source.sha256);
    const currentRecipe = r.mode === 'expert' ? recipeOf(r.recipe) : null;
    const currentKey = currentRecipe ? hash(JSON.stringify(currentRecipe)) : r.provenance?.codeSha256;
    if (!hex(currentKey) || (currentRecipe && currentKey !== r.recipeSha256)) fail('Missing reproducible method identity.');
    if (key && (key !== currentKey || kind !== r.mode || !isDeepStrictEqual(policy,r.policy) || ffmpeg !== r.ffmpeg || (!currentRecipe && (provenance.method !== r.provenance.method || provenance.toolVersion !== r.provenance.toolVersion)))) fail('Experiments must use the same method, tool version and delivery settings.');
    key=currentKey; kind=r.mode; recipe=currentRecipe; provenance=r.provenance; policy=r.policy; ffmpeg=r.ffmpeg;
    for (const name of ['standard','candidate']) {
      const path = join(dir,name+'.wav'); await unchanged(path,r[name].file);
      const result = await runner(['measure',path]);
      if (result?.schemaVersion!==1 || result.command!=='measure' || !isDeepStrictEqual(result.savedWav,r[name].savedWav)) fail('Saved measurements changed.');
      const meter = await independent(path);
      if (!isDeepStrictEqual(meter,r[name].independent) || gates(r.original,result.savedWav,meter,r.policy).length) fail('Experiment no longer passes measurement gates.');
    }
    evidence.push({reportSha256:id.sha256,sourceSha256:r.source.sha256,standardSha256:r.standard.file.sha256,candidateSha256:r.candidate.file.sha256,decision});
  }
  const proposal = {schemaVersion:1,command:'lab',status:'PROPOSAL',kind:kind==='expert'?'expert-recipe':'research-port-request',methodSha256:key,recipe,externalMethod:kind==='research'?{codeSha256:key,method:provenance.method,toolVersion:provenance.toolVersion}:null,policy,ffmpeg,evidence,automaticActivation:false,requiresMaintainerReview:true,limitations:['Listening decisions and external code lineage are supplied by the reviewer, not independently authenticated.','Use additional licensed diverse audio and regression tests before upstreaming. No source audio or scripts are embedded.']};
  await writeFile(p.out,JSON.stringify(proposal,null,2)+'\n',{flag:'wx'});
  return proposal;
}
async function lab(args,runner) { const p=parse(args); if (!p) return {help}; return p.mode==='learn'?learn(p,runner):experiment(p,runner); }
module.exports = { lab, recipeOf, filterOf, windowMetrics, gates, independent, LabUsageError };
