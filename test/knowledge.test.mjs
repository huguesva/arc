import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {claimStates} from '../src/claims.mjs';
import {revisionOf, knowledgeDir, inspectEvidence, snapshotKnowledge} from '../src/knowledge.mjs';
import {writeJson, sha256, appendJsonl} from '../src/fsutil.mjs';
import {tempRepo, makeCampaign, commitFiles, context} from './helpers.mjs';
import {tick} from '../src/controller.mjs';
import {loadTurns} from '../src/turns.mjs';

function setup() {
  const {repo, commit} = tempRepo();
  const source = commitFiles(repo, {'Proof.md': 'A complete proof.'});
  const c = makeCampaign({repo, commit, config: {research_profile: 'mathematical'}});
  const record = (id, extra = {}) => ({schema: 'arc.claim/1', id, title: id, kind: 'lemma', statement: 'For every x, P(x).', assumptions: [], status: 'candidate', source_commit: source, proof_paths: ['Proof.md'], dependencies: [], evidence: [], ...extra});
  const put = r => writeJson(path.join(knowledgeDir(c), `${r.id}.json`), r);
  return {c, record, put, repo};
}

test('proof revisions and transitive dependencies invalidate audits, retaining immutable snapshots', () => {
  const {c, record, put, repo} = setup();
  const a = record('C1'); put(a);
  const b = record('C2', {dependencies: [{id:'C1', revision:revisionOf(a)}]}); put(b);
  put(record('C3', {dependencies: [{id:'C2', revision:revisionOf(b)}]}));
  const before = claimStates(c); snapshotKnowledge(c, before);
  writeJson(path.join(c.paths.state, 'claims.json'), {audits: Object.fromEntries(before.map(cl => [cl.id, {hash: cl.hash, verdict:'supported'}]))});
  appendJsonl(c.paths.reviews, {claim:'C3', hash:before[2].hash, verdict:'accept'});
  assert.equal(claimStates(c)[2].state, 'reviewed:accept');
  const source = commitFiles(repo, {'Proof.md':'A revised proof.'});
  put({...a, source_commit:source});
  const after = claimStates(c);
  assert.equal(after[0].audit, null);
  assert.equal(after[1].state, 'stale'); assert.equal(after[2].state, 'stale');
  assert.equal(after[2].audit, null);
  const snapshot = JSON.parse(fs.readFileSync(path.join(c.paths.state,'knowledge',`${before[0].hash}.json`)));
  assert.equal(snapshot.sources[0].text, 'A complete proof.');
  fs.writeFileSync(c.paths.findings,'# Empty summary');
  assert.equal(claimStates(c).length,3);
});

test('cycles, missing dependencies, revoked results and malformed files fail closed', () => {
  const {c,record,put} = setup();
  put(record('C1',{dependencies:[{id:'C2',revision:'a'.repeat(64)}]}));
  put(record('C2',{dependencies:[{id:'C1',revision:'b'.repeat(64)}]}));
  put(record('C3',{dependencies:[{id:'C9',revision:'c'.repeat(64)}]}));
  fs.writeFileSync(path.join(knowledgeDir(c),'C4.json'),'{');
  const states = claimStates(c);
  assert.equal(states.length,4); assert.ok(states.every(cl=>cl.state==='stale'));
  const revoked = record('C5',{status:'refuted'}); put(revoked);
  put(record('C6',{dependencies:[{id:'C5',revision:revisionOf(revoked)}]}));
  assert.match(claimStates(c).find(c=>c.id==='C6').issues.join(' '), /refuted/);
});

test('evidence requires completed request, matching job, file hash, and no path escape', () => {
  const {c} = setup();
  const root = path.join(c.paths.artifacts,'check'); fs.mkdirSync(root,{recursive:true});
  const e = {request:'check',path:'proof.json'};
  fs.writeFileSync(path.join(root,e.path),'proof');
  writeJson(path.join(c.paths.state,'requests','check.json'),{status:'finished',slurm_state:'COMPLETED',job_id:'123'});
  writeJson(path.join(root,'execution.json'),{exit_code:0,job_id:'123',outputs:[{path:e.path,sha256:sha256('proof')}]});
  assert.equal(inspectEvidence(c,e).valid,true);
  fs.writeFileSync(path.join(root,e.path),'changed');
  assert.match(inspectEvidence(c,e).error,/changed/);
  assert.equal(inspectEvidence(c,{...e,path:'../outside'}).valid,false);
  fs.rmSync(path.join(root,e.path)); fs.symlinkSync(c.paths.config,path.join(root,e.path));
  assert.match(inspectEvidence(c,e).error,/symlink/);
});

test('auditor is bound to structured revisions and missing verdicts remain due', () => {
  const {c,record,put} = setup(); put(record('C1'));
  c.config.auditor = {...c.config.worker, every_min:1};
  writeJson(c.paths.config,c.config);
  const ctx = context(c);
  tick(ctx); ctx.now+=1000; tick(ctx);
  assert.equal(loadTurns(c).auditor.n,1);
  ctx.now+=60000; tick(ctx);
  assert.equal(loadTurns(c).auditor.n,2,'empty stub report does not silently complete review');
  const prompt = fs.readFileSync(path.join(c.paths.turns,'auditor-0002.prompt.md'),'utf8');
  assert.match(prompt,/Exact proof snapshot/);
});

test('negative reviews on a premise invalidate downstream acceptance without editing the premise', () => {
  const {c,record,put} = setup();
  const a=record('C1'); put(a); put(record('C2',{dependencies:[{id:'C1',revision:revisionOf(a)}]}));
  const before=claimStates(c);
  appendJsonl(c.paths.reviews,{claim:'C2',hash:before[1].hash,verdict:'accept'});
  writeJson(path.join(c.paths.state,'claims.json'),{audits:{C1:{hash:before[0].hash,verdict:'unsupported'}}});
  const after=claimStates(c);
  assert.equal(after[1].state,'stale');
  assert.match(after[1].issues.join(' '),/negative review/);
  assert.equal(after[0].revision,before[0].revision);
});
