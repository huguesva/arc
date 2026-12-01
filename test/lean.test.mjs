import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {parseAxioms, runVerification} from '../src/lean-check.mjs';
import {validatePolicy, verificationPlan, formalEvidence} from '../src/verification.mjs';
import {freeze} from '../src/freeze.mjs';
import {validateRequest} from '../src/request.mjs';
import {writeJson, sha256} from '../src/fsutil.mjs';
import {tempRepo, commitFiles, makeCampaign, request} from './helpers.mjs';

const ROOT=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function setup(proof) {
  const {repo}=tempRepo();
  const files={};
  for (const f of ['lean-toolchain','lakefile.toml','lake-manifest.json','Definitions.lean','Proofs.lean','prepare.sh']) files[f]=fs.readFileSync(path.join(ROOT,'examples/mathematical/lean',f),'utf8');
  const policy={...JSON.parse(fs.readFileSync(path.join(ROOT,'examples/mathematical/lean-policy.json'),'utf8')),project:'.'};
  files['policy.json']=JSON.stringify(policy);
  const pin=commitFiles(repo,files);
  const source=proof ? commitFiles(repo,{'Proofs.lean':proof}) : pin;
  const c=makeCampaign({repo,commit:pin,config:{research_profile:'mathematical',verification:{commit:pin,policy:'policy.json'}}});
  const r=request(source,{id:'proof-check',gpus:0,script:'prepare.sh',verification:true,expected_outputs:['verification.json','verification.log']});
  const frozen=freeze({campaign:c,record:{request:r,sha256:sha256(JSON.stringify(r))},route:{args:[]}});
  return {c,r,...frozen};
}

test('axiom parser rejects sorry, custom/native axioms and ambiguous/missing reports',()=>{
  assert.deepEqual(parseAxioms("'foo' depends on axioms: [propext, Classical.choice, Quot.sound]\n",['foo'])[0].axioms,['propext','Classical.choice','Quot.sound']);
  assert.deepEqual(parseAxioms("'foo' does not depend on any axioms\n",['foo'])[0].axioms,[]);
  for (const axioms of ['sorryAx','bad','Lean.ofReduceBool','foo._native.native_decide.ax_1']) assert.throws(()=>parseAxioms(`'foo' depends on axioms: [${axioms}]`,['foo']),/disallowed/);
  assert.throws(()=>parseAxioms('', ['foo']),/missing/);
  assert.throws(()=>parseAxioms("'foo' does not depend on any axioms\n'foo' does not depend on any axioms",['foo']),/ambiguous/);
});

test('verification pin protects definitions and targets; normal exploratory requests remain possible',()=>{
  const {c,r,out,provenance}=setup();
  assert.equal(verificationPlan(c,r).policy.targets[0].declaration,'selfDiscrepancy');
  assert.equal(provenance.verification.policy_path,'policy.json');
  const wrapper=fs.readFileSync(path.join(out,'run.sh'),'utf8');
  assert.match(wrapper,/sha256sum --check --status/); assert.match(wrapper,/verify.mjs/);
  const modified=commitFiles(c.config.repo,{'Definitions.lean':'def squaredDiscrepancy (a b : Int) : Int := 0\n'});
  assert.throws(()=>verificationPlan(c,{...r,source_commit:modified}),/protected file changed/);
  assert.equal(verificationPlan(c,{...r,verification:false,source_commit:modified}),null);
  assert.ok(validateRequest({...r,expected_outputs:['verification.json']}).length);
  assert.ok(validateRequest({...r,expected_outputs:{}}).length);
  assert.ok(validatePolicy({schema:'arc.lean-policy/1'}).length);
  assert.throws(()=>verificationPlan({...c,config:{...c.config,verification:undefined}},r),/requires campaign/);
});

// Real integration is opt-in locally and required in the Lean CI job. Always run on a compute node on Slurm hosts.
const live={skip:process.env.ARC_TEST_LEAN !== '1'};
const run = ({out}) => spawnSync('bash',[path.join(out,'run.sh')],{encoding:'utf8',env:{...process.env,SLURM_JOB_ID:'123',LEAN_NUM_THREADS:'2'}});

test('real Lean: frozen wrapper checks target, records receipts, and binds a mathematical claim',live,()=>{
  const fixture=setup(); const {c,r,out}=fixture;
  const result=run(fixture);
  assert.equal(result.status,0,result.stderr+'\n'+fs.readFileSync(path.join(out,'verification.log'),'utf8'));
  const receipt=JSON.parse(fs.readFileSync(path.join(out,'verification.json')));
  assert.equal(receipt.result,'passed'); assert.equal(receipt.checks.axioms,true);
  writeJson(path.join(c.paths.state,'requests',`${r.id}.json`),{status:'finished',slurm_state:'COMPLETED',job_id:'123',request:r});
  const claim={record:{source_commit:r.source_commit,proof_paths:['Proofs.lean'],evidence:[{request:r.id,path:'verification.json'}],ext:{lean:{request:r.id,declarations:['selfDiscrepancy']}}}};
  assert.equal(formalEvidence(c,claim).status,'lean-checked');
  assert.equal(formalEvidence(c,{record:{...claim.record,source_commit:'0'.repeat(40)}}).status,'unverified');
  receipt.targets[0].type='True'; writeJson(path.join(out,'verification.json'),receipt);
  assert.equal(formalEvidence(c,claim).status,'unverified','changed receipts cannot retain verification');
});

for (const [name,proof] of [
  ['sorry','import Definitions\ntheorem selfDiscrepancy (d : Int) : squaredDiscrepancy d d = 0 := by sorry\n'],
  ['transitive sorry','import Definitions\nlemma gap (d : Int) : squaredDiscrepancy d d = 0 := by sorry\ntheorem selfDiscrepancy (d : Int) : squaredDiscrepancy d d = 0 := gap d\n'],
  ['custom axiom','import Definitions\naxiom gap : ∀ d : Int, squaredDiscrepancy d d = 0\ntheorem selfDiscrepancy (d : Int) : squaredDiscrepancy d d = 0 := gap d\n'],
  ['changed target','import Definitions\ntheorem selfDiscrepancy : True := by trivial\n'],
]) test(`real Lean rejects ${name}`,live,()=>{
  const fixture=setup(proof); const result=run(fixture);
  assert.notEqual(result.status,0);
  const receipt=JSON.parse(fs.readFileSync(path.join(fixture.out,'verification.json')));
  assert.equal(receipt.result,'failed');
});

test('real Lean: preparation edits do not change the checked frozen proof',live,()=>{
  const fixture=setup('import Definitions\ntheorem selfDiscrepancy (d : Int) : squaredDiscrepancy d d = 0 := by sorry\n');
  const source=commitFiles(fixture.c.config.repo,{'prepare.sh':"printf 'import Definitions\\ntheorem selfDiscrepancy (d : Int) : squaredDiscrepancy d d = 0 := by simp [squaredDiscrepancy]\\n' > Proofs.lean\n"});
  const r={...fixture.r,id:'edited-source',source_commit:source};
  const frozen=freeze({campaign:fixture.c,record:{request:r,sha256:sha256(JSON.stringify(r))},route:{args:[]}});
  assert.notEqual(run(frozen).status,0,'the source with sorry is still the one checked');
});

test('real Lean: the shipped nested-project example runs through the controller wrapper',live,()=>{
  const {repo}=tempRepo();
  const files={};
  for (const f of ['lean-toolchain','lakefile.toml','lake-manifest.json','Definitions.lean','Proofs.lean','prepare.sh']) {
    const name=`examples/mathematical/lean/${f}`;
    files[name]=fs.readFileSync(path.join(ROOT,name),'utf8');
  }
  files['examples/mathematical/lean-policy.json']=fs.readFileSync(path.join(ROOT,'examples/mathematical/lean-policy.json'),'utf8');
  const commit=commitFiles(repo,files);
  const config=JSON.parse(fs.readFileSync(path.join(ROOT,'examples/mathematical/campaign.json'),'utf8'));
  const c=makeCampaign({repo,commit,config:{...config,repo,base_commit:commit,verification:{...config.verification,commit}}});
  const r={...JSON.parse(fs.readFileSync(path.join(ROOT,'examples/mathematical/request.json'),'utf8')),source_commit:commit};
  assert.deepEqual(validateRequest(r),[]);
  const frozen=freeze({campaign:c,record:{request:r,sha256:sha256(JSON.stringify(r))},route:{args:[]}});
  const result=run(frozen);
  assert.equal(result.status,0,result.stderr);
});


test('requested replay and external checks fail closed and preserve diagnostics',()=>{
  for (const mode of ['replay','external_check']) {
    const fixture=setup();
    const planFile=path.join(fixture.out,'verification-plan.json');
    const plan=JSON.parse(fs.readFileSync(planFile));
    plan.policy[mode]=mode==='replay'?true:'prepare.sh';
    writeJson(planFile,plan);
    const command=(bin,args,options)=>{
      if (bin==='tar') return spawnSync(bin,args,options);
      if (args.includes('--version')) return {status:0,stdout:'Lean (version 4.24.0, Release)'};
      if (args.includes('lean4checker') || bin==='bash') return {status:1,stderr:'required verifier unavailable'};
      if (args.includes('ArcVerificationQuery.lean')) return {status:0,stdout:"'selfDiscrepancy' does not depend on any axioms\n"};
      return {status:0,stdout:''};
    };
    const receipt=runVerification(planFile,fixture.out,{command});
    assert.equal(receipt.result,'failed');
    assert.equal(receipt.checks.axioms,true);
    assert.match(fs.readFileSync(path.join(fixture.out,'verification.log'),'utf8'),/required verifier unavailable/);
  }
});

test('real Lean: auditor-authored probe compiles in its snapshot and pinned verification remains independent', live, () => {
  const {c, r} = setup();
  const {script, ...base} = r;
  const audit = {...base, id: 'audit-0001-1', script_text: `set -euo pipefail
lake build +Proofs > "$ARC_RUN_DIR/probe.log" 2>&1
cat > AuditorProbe.lean <<'LEAN'
import Proofs
example (d : Int) : squaredDiscrepancy d d = 0 := selfDiscrepancy d
#print axioms selfDiscrepancy
LEAN
lake env lean AuditorProbe.lean >> "$ARC_RUN_DIR/probe.log" 2>&1
`, expected_outputs: ['probe.log', 'verification.json', 'verification.log']};
  const frozen = freeze({campaign: c, record: {request: audit, sha256: sha256(JSON.stringify(audit))}, route: {args: []}});
  const result = run(frozen);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(frozen.out, 'verification.json'))).result, 'passed');
  assert.match(fs.readFileSync(path.join(frozen.out, 'probe.log'), 'utf8'), /selfDiscrepancy/);
  assert.equal(fs.existsSync(path.join(c.paths.worktree, 'AuditorProbe.lean')), false);
});

test('real Lean: an inline audit script cannot repair sorry in the archive checked by the pinned verifier', live, () => {
  const {c, r} = setup('import Definitions\ntheorem selfDiscrepancy (d : Int) : squaredDiscrepancy d d = 0 := by sorry\n');
  const {script, ...base} = r;
  const audit = {...base, id: 'audit-0001-1', script_text: `cat > Proofs.lean <<'LEAN'
import Definitions
theorem selfDiscrepancy (d : Int) : squaredDiscrepancy d d = 0 := by simp [squaredDiscrepancy]
LEAN
`};
  const frozen = freeze({campaign: c, record: {request: audit, sha256: sha256(JSON.stringify(audit))}, route: {args: []}});
  const result = run(frozen);
  assert.notEqual(result.status, 0);
  const receipt = JSON.parse(fs.readFileSync(path.join(frozen.out, 'verification.json')));
  assert.equal(receipt.result, 'failed');
  assert.match(receipt.error, /sorryAx/);
});
