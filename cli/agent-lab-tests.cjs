'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtemp, rm, readFile, writeFile, readdir } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { lab, recipeOf, filterOf, windowMetrics, gates, independent } = require('./agent-lab.cjs');
const hash = b => createHash('sha256').update(b).digest('hex');
const recipe = {schemaVersion:1,steps:[{type:'eq',hz:1000,q:1,db:-1}]};
const ff = (...args) => execFileSync('ffmpeg',['-nostdin','-hide_banner','-v','error','-n',...args]);
const rate = 48000;
let hasFFmpeg = true;
try { execFileSync('ffmpeg',['-version']); execFileSync('ffprobe',['-version']); } catch { hasFFmpeg = false; }
function wave(frequency) {
  const n=rate*3, data=Buffer.alloc(44+n*6);
  data.write('RIFF');data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);data.writeUInt32LE(16,16);
  data.writeUInt16LE(1,20);data.writeUInt16LE(2,22);data.writeUInt32LE(rate,24);data.writeUInt32LE(rate*6,28);data.writeUInt16LE(6,32);data.writeUInt16LE(24,34);data.write('data',36);data.writeUInt32LE(n*6,40);
  for(let i=0;i<n;i++){
    const t=i/rate, p=t%1, env=p<0.025?0.32*Math.sin(Math.PI*p/0.025):0;
    for(let c=0;c<2;c++){
      const sample=(0.115+env)*Math.sin(2*Math.PI*frequency*t)+0.025*Math.sin(2*Math.PI*(c?530:740)*t);
      data.writeIntLE(Math.round(sample*8388607),44+i*6+c*3,3);
    }
  }
  return data;
}
async function fixture(t) { const dir=await mkdtemp(join(tmpdir(),'sweet-daw-lab-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir; }
// Real local FFmpeg rendering/measurement. The Sweet DAW runner is injected, not the bundled DSP.
async function runner(args) {
  const [command,path] = args;
  if (command==='optimize') {
    const output=args[args.indexOf('-o')+1], target=Number(args.find(x=>x.startsWith('--target-lufs=')).split('=')[1]);
    const before=await independent(path);
    ff('-i',path,'-af','volume='+(target-before.integratedLufs)+'dB','-c:a','pcm_s24le',output);
    return {schemaVersion:1,command,status:'COMPLETE'};
  }
  assert.equal(command,'measure');
  const m=await independent(path);
  const f=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','a:0','-show_streams','-of','json',path])).streams[0];
  return {schemaVersion:1,command,savedWav:{status:'measured',method:'sweet-daw-loudness-analyzer',approximate:true,sampleRate:Number(f.sample_rate),channels:f.channels,frameCount:Number(f.duration_ts),bitDepth:f.bits_per_sample,integratedLufs:m.integratedLufs,truePeakDbtp:m.truePeakDbtp,samplePeakDbfs:m.truePeakDbtp,clippedSampleRatio:0}};
}

test('recipe schema, numeric bounds, injection and Nyquist guard',()=>{
  assert.equal(filterOf(recipeOf(recipe),48000),'equalizer=f=1000:t=q:w=1:g=-1:r=f64');
  for(const steps of [[{type:'exec',cmd:'bad'}],[{type:'eq',hz:'1000;bad',q:1,db:0}],[{type:'gain',db:4}],[{type:'gain',db:3},{type:'gain',db:3},{type:'gain',db:3}],[{type:'gain',db:0,extra:'bad'}]]) assert.throws(()=>recipeOf({schemaVersion:1,steps}));
  assert.throws(()=>filterOf(recipeOf({schemaVersion:1,steps:[{type:'lowpass',hz:12000}]}),16000),/Nyquist/);
});

test('waveform guard detects inversion and stereo collapse; rejects missing metric policy',()=>{
  const a=Buffer.alloc(8000),b=Buffer.alloc(8000),c=Buffer.alloc(8000);
  for(let i=0;i<1000;i++){const l=Math.sin(i/10),r=Math.cos(i/11);a.writeFloatLE(l,i*8);a.writeFloatLE(r,i*8+4);b.writeFloatLE(-l,i*8);b.writeFloatLE(-r,i*8+4);c.writeFloatLE((l+r)/2,i*8);c.writeFloatLE((l+r)/2,i*8+4);}
  assert.ok(windowMetrics(a,b,2).similarity<0);assert.ok(windowMetrics(a,c,2).sideChangeDb>6);assert.ok(windowMetrics(a,a,2).similarity>0.999);
  assert.deepEqual(gates({}, {}, {}, {}),['UNMEASURABLE']);
});

test('expert and learning: two distinct sources, real FFmpeg, no automatic activation', {skip:!hasFFmpeg}, async t=>{
  const dir=await fixture(t), recipePath=join(dir,'recipe.json');await writeFile(recipePath,JSON.stringify(recipe));
  const dirs=[], decisions=[];
  for(const f of [440,620]){
    const source=join(dir,f+'.wav'), original=wave(f), out=join(dir,'run-'+f);await writeFile(source,original);
    const result=await lab(['expert',source,'--recipe',recipePath,'--out',out,'--target-lufs=-18'],runner);
    assert.equal(result.status,'REVIEW_REQUIRED',JSON.stringify(result));assert.equal(result.listening,'NOT_EXECUTED');assert.equal(result.coherence.pass,true);
    assert.deepEqual(await readFile(source),original);assert.equal(hash(await readFile(join(out,'candidate.wav'))),result.candidate.file.sha256);
    assert.deepEqual((await readdir(out)).sort(),['candidate.wav','report.json','standard.wav']);
    await assert.rejects(lab(['expert',source,'--recipe',recipePath,'--out',out],runner),/already exists/);
    dirs.push(out);decisions.push({reportSha256:hash(await readFile(join(out,'report.json'))),preferred:'candidate',levelMatched:true,rationale:'Synthetic test declaration, not a real listening result.'});
  }
  const review=join(dir,'review.json'), proposal=join(dir,'proposal.json');await writeFile(review,JSON.stringify({schemaVersion:1,decisions}));
  const result=await lab(['learn',...dirs,'--review',review,'--out',proposal],runner);
  assert.equal(result.status,'PROPOSAL');assert.equal(result.automaticActivation,false);assert.deepEqual(recipeOf(JSON.parse(await readFile(proposal))),recipe);
  await assert.rejects(lab(['learn',dirs[0],dirs[0],'--review',review,'--out',join(dir,'duplicate.json')],runner),/distinct/);
  await writeFile(join(dirs[1],'candidate.wav'),'tamper');
  await assert.rejects(lab(['learn',...dirs,'--review',review,'--out',join(dir,'tamper.json')],runner),/identity changed/);
});

test('research checks provenance and rejects wrong-content candidate even with matching loudness', {skip:!hasFFmpeg}, async t=>{
  const dir=await fixture(t), source=join(dir,'source.wav'), candidate=join(dir,'external.wav'), wrong=join(dir,'wrong.wav'), provenance=join(dir,'provenance.json');
  await writeFile(source,wave(440));await writeFile(wrong,wave(700));
  const normalize=async path=>{const out=join(dir,'norm-'+hash(await readFile(path)).slice(0,8)+'.wav');await runner(['optimize',path,'-o',out,'--target-lufs=-18']);return out;};
  const good=await normalize(source), bad=await normalize(wrong);
  for(const [p,expected] of [[good,'REVIEW_REQUIRED'],[bad,'FAILED']]){
    await writeFile(candidate,await readFile(p));
    await writeFile(provenance,JSON.stringify({schemaVersion:1,sourceSha256:hash(await readFile(source)),candidateSha256:hash(await readFile(candidate)),codeSha256:'a'.repeat(64),method:'test gain',toolVersion:'test'}));
    const out=join(dir,expected), result=await lab(['research',source,'--candidate',candidate,'--provenance',provenance,'--out',out,'--target-lufs=-18'],runner);
    assert.equal(result.status,expected,JSON.stringify(result));if(expected==='FAILED'){assert.ok(result.candidate.reasons.includes('CONTENT_OR_STEREO_CHANGE'));assert.ok(!(await readdir(dir)).includes(expected));}
  }
  await writeFile(candidate,wave(250));
  await assert.rejects(lab(['research',source,'--candidate',candidate,'--provenance',provenance,'--out',join(dir,'bad-hash')],runner),/provenance/);
});
