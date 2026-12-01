import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {validateConfig} from '../src/campaign.mjs';
import {agentCommand} from '../src/agents.mjs';
import {tick} from '../src/controller.mjs';
import {loadTurns} from '../src/turns.mjs';
import {tempRepo, makeCampaign, context, request, writeRequest} from './helpers.mjs';

test('mathematical defaults keep reasoning active with and without jobs; explicit cadence wins', () => {
  const {repo, commit} = tempRepo();
  const c = makeCampaign({repo, commit, pauseWorker: false, config: {research_profile: 'mathematical', gpu_cap: 0}});
  assert.equal(c.config.cadence.idle_max_min, 2);
  const ctx = context(c);
  const advance = minutes => { ctx.now += minutes * 60000; tick(ctx); ctx.now += 1000; tick(ctx); };
  advance(0); advance(2); advance(2);
  assert.equal(loadTurns(c).worker.n, 3);
  writeRequest(c, request(commit, {gpus: 0}));
  advance(2); advance(2);
  const rs = loadTurns(c).worker;
  assert.equal(rs.n, 5);
  assert.equal(rs.totals.checkins ?? 0, 0);
  const prompt = fs.readFileSync(path.join(c.paths.turns, 'worker-0005.prompt.md'), 'utf8');
  assert.match(prompt, /mathematical research worker/);
  assert.match(prompt, /Request schema/);
  const other = makeCampaign({repo, commit, config: {research_profile: 'mathematical', cadence: {busy_turn: 'checkin', idle_min: 7}}});
  assert.equal(other.config.cadence.busy_turn, 'checkin');
  assert.equal(other.config.cadence.idle_min, 7);
});

test('profiles and web capabilities validate; experimental defaults remain unchanged', () => {
  const {repo, commit} = tempRepo();
  const c = makeCampaign({repo, commit});
  assert.equal(c.config.research_profile, 'experimental');
  assert.equal(c.config.cadence.idle_max_min, 240);
  assert.equal(c.config.cadence.busy_turn, 'checkin');
  assert.deepEqual(validateConfig(c.config), []);
  for (const extra of [{research_profile: 'maths'}, {cadence: {busy_turn: 'sometimes'}}, {worker: {...c.config.worker, web: 'yes'}}]) {
    assert.ok(validateConfig({...c.config, ...extra}).length);
  }
  const ctx = {worktree: '/work', campaignDir: '/campaign', reportFile: '/report'};
  for (const agent of ['codex', 'claude']) {
    const args = agentCommand('auditor', {agent, model: 'model', web: true}, ctx).args.join(' ');
    assert.match(args, agent === 'codex' ? /web_search="live"/ : /WebSearch,WebFetch/);
    assert.match(args, agent === 'codex' ? /read-only/ : /Bash\(git show/);
  }
});
