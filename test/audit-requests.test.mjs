import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {publishAuditRequests} from '../src/audit-requests.mjs';
import {validateRequest, validateInRepo} from '../src/request.mjs';
import {validateConfig} from '../src/campaign.mjs';
import {freeze} from '../src/freeze.mjs';
import {tick} from '../src/controller.mjs';
import {loadTurns, harvest, runsToCheck} from '../src/turns.mjs';
import {readJson, writeJson, sha256} from '../src/fsutil.mjs';
import {tempRepo, makeCampaign, request, context, record, writeRequest, STUB_AGENT} from './helpers.mjs';

const block = q => '```arc-request\n' + JSON.stringify(q) + '\n```\n';
const proposal = (commit, extra = {}) => {
  const {id, script, ...q} = request(commit, {gpus: 0, ...extra});
  return {...q, script_text: 'echo independent > "$ARC_RUN_DIR/probe.log"', expected_outputs: ['probe.log'], ...extra};
};
function setup(config = {}) {
  const {repo, commit} = tempRepo();
  const c = makeCampaign({repo, commit, config: {auditor: {agent: 'claude', model: 'stub-model', bin: STUB_AGENT, requests: true, every_min: 1}, ...config}});
  return {c, commit};
}

test('requests are opt-in; schema requires exactly one script form and applies forbidden names to both', () => {
  const {c, commit} = setup();
  assert.deepEqual(validateConfig(c.config), []);
  assert.ok(validateConfig({...c.config, auditor: {...c.config.auditor, requests: 'yes'}}).length);
  const q = {...proposal(commit), id: 'probe'};
  assert.deepEqual(validateRequest(q), []);
  assert.deepEqual(validateInRepo(q, c.config.repo), []);
  assert.ok(validateRequest({...q, script: 'experiments/train.sh'}).length);
  assert.ok(validateRequest({...q, script_text: undefined}).length);
  assert.match(validateInRepo({...q, script_text: 'sbatch job.sh'}, c.config.repo).join(), /may not submit/);
  assert.match(validateInRepo({...q, script_text: 'custom-launch job'}, c.config.repo, ['custom-launch']).join(), /custom-launch/);
  c.config.auditor.requests = false;
  const receipts = publishAuditRequests(c, 'auditor-0001', block(proposal(commit)));
  assert.match(receipts[0].error, /not enabled/);
  assert.equal(fs.readdirSync(c.paths.requests).length, 0);
});

test('publication freezes attribution, recovers after partial harvest and never overwrites a request', () => {
  const {c, commit} = setup();
  const report = block(proposal(commit)) + block(proposal(commit, {hypothesis: 'second'}));
  const first = publishAuditRequests(c, 'auditor-0003', report);
  assert.deepEqual(first.map(r => r.id), ['audit-0003-1', 'audit-0003-2']);
  const file = path.join(c.paths.requests, 'audit-0003-1.json');
  const original = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(original).ext.arc_audit, {turn: 'auditor-0003', report_sha256: sha256(report)});
  // A crash can leave just the first request published, without a turn-state update.
  fs.unlinkSync(path.join(c.paths.requests, 'audit-0003-2.json'));
  assert.deepEqual(publishAuditRequests(c, 'auditor-0003', report), first);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  const conflict = publishAuditRequests(c, 'auditor-0003', block(proposal(commit, {hypothesis: 'changed'})));
  assert.match(conflict[0].error, /different content/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  const malformed = publishAuditRequests(c, 'auditor-0004', '```arc-request\nnot JSON\n```\n' + block({}) + block({...proposal(commit), id: 'chosen'}));
  assert.ok(malformed.every(r => r.error));
  assert.deepEqual(readJson(path.join(c.paths.turns, 'auditor-0004.requests.json')), malformed);
});

test('harvest retries IO failures before advancing state; failed model turns publish nothing', () => {
  const {c, commit} = setup();
  const turns = loadTurns(c);
  turns.auditor.active = {n: 1, started_at: 0, claim_hashes: {}, run_ids: []};
  const base = path.join(c.paths.turns, 'auditor-0001');
  fs.writeFileSync(base + '.md', block(proposal(commit)));
  writeJson(base + '.exit.json', {ok: true});
  fs.rmdirSync(c.paths.requests);
  fs.writeFileSync(c.paths.requests, 'simulate unavailable request directory');
  const ctx = context(c);
  assert.throws(() => harvest(c, 'auditor', {...ctx, turns}));
  assert.equal(turns.auditor.active.n, 1);
  assert.equal(turns.auditor.totals.turns, 0);
  fs.unlinkSync(c.paths.requests); fs.mkdirSync(c.paths.requests);
  harvest(c, 'auditor', {...ctx, turns});
  assert.equal(turns.auditor.active, null);
  assert.ok(fs.existsSync(path.join(c.paths.requests, 'audit-0001-1.json')));
  turns.auditor.active = {n: 2, started_at: 0};
  fs.writeFileSync(path.join(c.paths.turns, 'auditor-0002.md'), block(proposal(commit)));
  writeJson(path.join(c.paths.turns, 'auditor-0002.exit.json'), {ok: false, error: 'provider failed'});
  harvest(c, 'auditor', {...ctx, turns});
  assert.equal(fs.existsSync(path.join(c.paths.requests, 'audit-0002-1.json')), false);
});

test('inline scripts run from frozen source, preserve worker files, hash outputs and reject tampering', () => {
  const {c, commit} = setup();
  const report = block(proposal(commit, {script_text: 'set -eu\nprintf probe > LocalProbe.lean\ncat LocalProbe.lean > "$ARC_RUN_DIR/probe.log"\n'}));
  const [{id}] = publishAuditRequests(c, 'auditor-0001', report);
  const file = path.join(c.paths.requests, `${id}.json`);
  const q = readJson(file);
  const {out, provenance} = freeze({campaign: c, record: {request: q, sha256: sha256(fs.readFileSync(file))}, route: {args: []}});
  assert.equal(provenance.script_sha256, sha256(q.script_text));
  const run = () => spawnSync('bash', [path.join(out, 'run.sh')], {encoding: 'utf8', env: {...process.env, SLURM_JOB_ID: '123'}});
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(out, 'probe.log'), 'utf8'), 'probe');
  assert.equal(fs.existsSync(path.join(c.paths.worktree, 'LocalProbe.lean')), false);
  assert.equal(readJson(path.join(out, 'execution.json')).outputs[0].sha256, sha256('probe'));
  fs.appendFileSync(path.join(out, 'request-script.sh'), '\necho tampered\n');
  assert.notEqual(run().status, 0);
});

test('auditor requests traverse shared admission and failure feedback without another scheduler', () => {
  const {c, commit} = setup({gpu_cap: 2});
  fs.writeFileSync(c.paths.findings, '### C1 — claim\nEvidence: pending\n');
  fs.writeFileSync(path.join(c.dir, 'stub-report-auditor'), block(proposal(commit, {gpus: 2})));
  const ctx = context(c);
  writeRequest(c, request(commit, {id: 'worker-job', gpus: 2}));
  tick(ctx); // worker job + auditor turn
  ctx.now += 1000; tick(ctx); // harvest request
  ctx.now += 1000; tick(ctx); // scan; existing allocation consumes the shared budget
  assert.equal(record(c, 'audit-0001-1').status, 'queued');
  assert.equal(ctx.slurm.jobs.size, 1);
  ctx.slurm.set(record(c, 'worker-job').job_id, 'COMPLETED');
  ctx.now += 1000; tick(ctx);
  const audit = record(c, 'audit-0001-1');
  assert.equal(audit.status, 'submitted');
  ctx.slurm.set(audit.job_id, 'FAILED', '1:0');
  fs.writeFileSync(path.join(c.dir, 'stub-report-auditor'), 'C1: can\'t tell — failed check\nMaterial issues: none\n');
  ctx.now += 61000; tick(ctx);
  const prompt = fs.readFileSync(path.join(c.paths.turns, 'auditor-0002.prompt.md'), 'utf8');
  assert.match(prompt, /audit-0001-1.*FAILED/);
  assert.match(prompt, /requested by auditor-0001/);
  ctx.now += 1000; tick(ctx);
  assert.ok(loadTurns(c).auditor.checked_runs.includes(audit.id));
  assert.deepEqual(runsToCheck([record(c, audit.id)], loadTurns(c).auditor), []);
});

test('pause, deadline, rejected and dropped audit checks retain normal lifecycle semantics', () => {
  const {c, commit} = setup();
  publishAuditRequests(c, 'auditor-0001', block(proposal(commit)));
  fs.writeFileSync(path.join(c.paths.control, 'PAUSE_SUBMISSIONS'), 'test');
  const ctx = context(c);
  tick(ctx);
  assert.equal(record(c, 'audit-0001-1').status, 'queued');
  assert.equal(ctx.slurm.jobs.size, 0);
  fs.unlinkSync(path.join(c.paths.control, 'PAUSE_SUBMISSIONS'));
  c.config.deadline = new Date(ctx.now - 1).toISOString();
  tick(ctx);
  assert.equal(ctx.slurm.jobs.size, 0);
  c.config.deadline = 'none';
  publishAuditRequests(c, 'auditor-0002', block(proposal(commit, {script_text: 'sbatch forbidden'})));
  fs.writeFileSync(path.join(c.paths.withdraw, 'audit-0001-1'), 'withdraw check');
  ctx.now += 61000; tick(ctx);
  assert.equal(record(c, 'audit-0001-1').status, 'dropped');
  assert.equal(record(c, 'audit-0002-1').status, 'rejected');
  const due = runsToCheck([record(c, 'audit-0001-1'), record(c, 'audit-0002-1')], {});
  assert.deepEqual(due.sort(), ['audit-0001-1', 'audit-0002-1']);
});

test('malformed proposal feedback wakes a new audit without another claim or completed job', () => {
  const {c} = setup();
  fs.writeFileSync(c.paths.findings, '### C1 — claim\nEvidence: none\n');
  fs.writeFileSync(path.join(c.dir, 'stub-report-auditor'), 'C1: supported — example\n```arc-request\n{}\n```\n');
  const ctx = context(c);
  tick(ctx); ctx.now += 1000; tick(ctx);
  assert.ok(loadTurns(c).auditor.request_feedback.length);
  fs.writeFileSync(path.join(c.dir, 'stub-report-auditor'), 'Material issues: none');
  ctx.now += 61000; tick(ctx);
  assert.match(fs.readFileSync(path.join(c.paths.turns, 'auditor-0002.prompt.md'), 'utf8'), /publication errors/);
  ctx.now += 1000; tick(ctx);
  assert.deepEqual(loadTurns(c).auditor.request_feedback, []);
});

test('deadline drains unread audit results after cadence instead of finishing before their review', () => {
  const {c, commit} = setup();
  fs.unlinkSync(path.join(c.paths.control, 'PAUSE_WORKER'));
  c.config.auditor.every_min = 30;
  fs.writeFileSync(path.join(c.dir, 'stub-report-auditor'), 'Material issues: none');
  publishAuditRequests(c, 'auditor-0001', block(proposal(commit)));
  const ctx = context(c);
  tick(ctx);
  ctx.now += 1000; tick(ctx);
  const turns = loadTurns(c);
  turns.auditor.last_started_at = ctx.now; // a recent audit means the next result must wait for cadence
  writeJson(path.join(c.paths.state, 'turns.json'), turns);
  ctx.slurm.set(record(c, 'audit-0001-1').job_id, 'COMPLETED');
  ctx.now += 121000;
  c.config.deadline = new Date(ctx.now - 1).toISOString();
  tick(ctx); // worker reads the completed-job news; auditor not due yet
  ctx.now += 1000;
  assert.equal(tick(ctx).finished, false, 'unread audit result must keep the controller alive');
  assert.equal(loadTurns(c).auditor.active, null);
  ctx.now += 30 * 60000;
  tick(ctx);
  assert.ok(loadTurns(c).auditor.active, 'the auditor still gets its turn after the deadline');
  ctx.now += 1000; tick(ctx);
  assert.ok(loadTurns(c).auditor.checked_runs.includes('audit-0001-1'));
  assert.equal(ctx.slurm.jobs.size, 1, 'draining reviews did not submit another job');
  ctx.now += 121000; tick(ctx);
  ctx.now += 1000;
  assert.equal(tick(ctx).finished, true, 'campaign finishes once both roles have consumed the results');
});
