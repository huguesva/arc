// Coordinator-pinned verification policy; normal requests remain unchanged.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {git, treeEntry} from './git.mjs';
import {sha256, readJson, writeJson, writeAtomic} from './fsutil.mjs';
import {relativeFile, evidenceFile, inspectEvidence} from './knowledge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IDENT = /^[A-Za-z_][A-Za-z0-9_']*(?:\.[A-Za-z_][A-Za-z0-9_']*)*$/;
export function validatePolicy(p) {
  const errors = [];
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ['policy must be an object'];
  for (const k of Object.keys(p)) if (!['schema','project','toolchain','targets','protected_paths','replay','external_check'].includes(k)) errors.push(`unknown verification policy field ${k}`);
  if (p.schema !== 'arc.lean-policy/1') errors.push('schema must be arc.lean-policy/1');
  if (p.project !== '.' && !relativeFile(p.project)) errors.push('project must be a relative directory or .');
  if (!/^leanprover\/lean4:v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(p.toolchain ?? '')) errors.push('toolchain must pin an exact leanprover/lean4 version');
  if (!Array.isArray(p.targets) || !p.targets.length || !p.targets.every(t => t && IDENT.test(t.module ?? '') && IDENT.test(t.declaration ?? '') && typeof t.type === 'string' && t.type.trim() && Object.keys(t).every(k => ['module','declaration','type'].includes(k)))) errors.push('targets need module, declaration and expected type');
  if (Array.isArray(p.targets) && new Set(p.targets.map(t=>t?.declaration)).size !== p.targets.length) errors.push('target declarations must be unique');
  if (!Array.isArray(p.protected_paths) || !p.protected_paths.every(relativeFile)) errors.push('protected_paths must be regular files relative to project');
  if (p.replay !== undefined && typeof p.replay !== 'boolean') errors.push('replay must be boolean');
  if (p.external_check !== undefined && !relativeFile(p.external_check)) errors.push('external_check must be a pinned script relative to project');
  return errors;
}

const blob = (repo, commit, file) => {
  const entry = treeEntry(repo, commit, file);
  if (!entry || entry.type !== 'blob' || !['100644','100755'].includes(entry.mode)) throw Error(`verification requires regular committed file ${file}`);
  return git(repo,['show',`${commit}:${file}`]);
};

export function verificationPlan(c, r) {
  if (!r.verification) return null;
  const pin = c.config.verification;
  if (!pin) throw Error('verification request requires campaign.verification {commit, policy}');
  const policyText = blob(c.config.repo, pin.commit, pin.policy);
  const policy = JSON.parse(policyText);
  const errors = validatePolicy(policy);
  if (errors.length) throw Error(errors.join('; '));
  const prefix = policy.project === '.' ? '' : policy.project + '/';
  const protectedFiles = [...new Set(['lean-toolchain','lake-manifest.json', ...policy.protected_paths, ...(policy.external_check ? [policy.external_check] : [])])];
  // At least one Lake configuration must be pinned; Lean DSL Lake files may execute code and are trusted inputs.
  const lakefile = ['lakefile.toml','lakefile.lean'].filter(f=>treeEntry(c.config.repo,pin.commit,prefix+f));
  if (!lakefile.length) throw Error('policy revision has no Lake configuration');
  protectedFiles.push(...lakefile);
  const protected_hashes = Object.fromEntries([...new Set(protectedFiles)].map(f=>[f,sha256(blob(c.config.repo,pin.commit,prefix+f))]));
  if (blob(c.config.repo,pin.commit,prefix+'lean-toolchain').trim() !== policy.toolchain) throw Error('policy and lean-toolchain differ');
  const manifest = JSON.parse(blob(c.config.repo,pin.commit,prefix+'lake-manifest.json'));
  if (!Array.isArray(manifest.packages) || manifest.packages.some(p=>p.type !== 'git' || !/^[a-f0-9]{40}$/.test(p.rev ?? ''))) throw Error('Lake dependencies must use exact Git revisions (path dependencies are not reproducible)');
  for (const [f,hash] of Object.entries(protected_hashes)) if (sha256(blob(c.config.repo,r.source_commit,prefix+f)) !== hash) throw Error(`verification protected file changed: ${f}; use an exploratory request or a new coordinator pin`);
  // No extra Lake config can shadow the pinned one.
  for (const f of ['lakefile.toml','lakefile.lean']) if (treeEntry(c.config.repo,r.source_commit,prefix+f) && !protectedFiles.includes(f)) throw Error(`unapproved Lake configuration ${f}`);
  for (const t of policy.targets) blob(c.config.repo,r.source_commit,prefix+t.module.replaceAll('.','/')+'.lean');
  return {schema:'arc.verification-plan/1', request_id:r.id, source_commit:r.source_commit, policy_commit:pin.commit,
    policy_path:pin.policy, policy_sha256:sha256(policyText), policy, protected_hashes};
}

export function freezeVerification(c, r, out, archiveHash) {
  const plan = verificationPlan(c,r);
  if (!plan) return null;
  const checker = fs.readFileSync(path.join(HERE,'lean-check.mjs'),'utf8');
  plan.archive_sha256 = archiveHash;
  plan.checker_sha256 = sha256(checker);
  writeAtomic(path.join(out,'verify.mjs'),checker);
  writeJson(path.join(out,'verification-plan.json'),plan);
  return {policy_commit:plan.policy_commit, policy_path:plan.policy_path, policy_sha256:plan.policy_sha256,
    checker_sha256:plan.checker_sha256, plan_sha256:sha256(fs.readFileSync(path.join(out,'verification-plan.json')))};
}

export function formalEvidence(c, claim) {
  const spec = claim.record?.ext?.lean;
  if (!spec) return {status:'not-requested'};
  try {
    if (!spec || typeof spec.request !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(spec.request) || !Array.isArray(spec.declarations) || !spec.declarations.length || !spec.declarations.every(n=>IDENT.test(n))) throw Error('ext.lean requires request and declarations');
    if (!claim.record.evidence.some(e=>e.request===spec.request && e.path==='verification.json')) throw Error('verification.json must be listed as claim evidence');
    const evidence = inspectEvidence(c,{request:spec.request,path:'verification.json'});
    if (!evidence.valid) throw Error(evidence.error);
    const root = path.join(c.paths.artifacts,spec.request);
    const receipt = readJson(evidenceFile(root,'verification.json'));
    const provenance = readJson(evidenceFile(root,'provenance.json'));
    const frozen = readJson(evidenceFile(root,'verification-plan.json'));
    if (!provenance?.verification || sha256(fs.readFileSync(evidenceFile(root,'verification-plan.json'))) !== provenance.verification.plan_sha256) throw Error('missing or changed controller verification plan');
    if (receipt.schema !== 'arc.lean-check/1' || receipt.result !== 'passed' || !receipt.checks?.build || !receipt.checks?.types || !receipt.checks?.axioms) throw Error('Lean verification did not pass');
    if (receipt.request_id !== spec.request || receipt.source_commit !== claim.record.source_commit || receipt.source_commit !== provenance.source_commit || receipt.source_commit !== frozen.source_commit) throw Error('proof source/request revision mismatch');
    for (const k of ['policy_sha256','checker_sha256']) if (receipt[k] !== provenance.verification[k] || receipt[k] !== frozen[k]) throw Error(`verification ${k} mismatch`);
    if (receipt.archive_sha256 !== provenance.archive_sha256 || receipt.archive_sha256 !== frozen.archive_sha256) throw Error('archive mismatch');
    if (claim.issues?.length) throw Error('claim has invalid dependencies or evidence');
    if (receipt.toolchain !== frozen.policy.toolchain) throw Error('toolchain mismatch');
    for (const name of spec.declarations) {
      const target = frozen.policy.targets.find(t=>t.declaration===name);
      const checked = receipt.targets?.find(t=>t.declaration===name);
      if (!target || !checked || checked.type !== target.type || !Array.isArray(checked.axioms) || checked.axioms.some(a=>!['propext','Classical.choice','Quot.sound'].includes(a))) throw Error(`target ${name} missing, changed or uses unexpected axioms`);
      const file = (frozen.policy.project === '.' ? '' : frozen.policy.project+'/') + target.module.replaceAll('.','/')+'.lean';
      if (!claim.record.proof_paths.includes(file)) throw Error(`claim must cite checked proof file ${file}`);
    }
    if (frozen.policy.replay && !receipt.checks?.kernel_replay) throw Error('missing required kernel replay');
    if (frozen.policy.external_check && !receipt.checks?.external) throw Error('missing external check');
    return {status:'lean-checked', request:spec.request, declarations:spec.declarations, checks:receipt.checks,
      scope:'Pinned formal targets only; intended meaning and novelty require separate review.'};
  } catch (err) { return {status:'unverified', error:err.message}; }
}
