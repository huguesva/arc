// Standalone checker, frozen by ARC into each verification artifact. No project imports or npm dependencies.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const allowed = new Set(['propext','Classical.choice','Quot.sound']);

export function parseAxioms(output, declarations) {
  const result = [];
  for (const declaration of declarations) {
    const name = declaration.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const regex = new RegExp(`^'${name}' (?:does not depend on any axioms|depends on axioms:\\s*\\[([^\\]]*)\\])\\s*$`,'gm');
    const matches = [...output.matchAll(regex)];
    if (matches.length !== 1) throw Error(`missing or ambiguous axiom report for ${declaration}`);
    const axioms = (matches[0][1] ?? '').split(',').map(s=>s.trim()).filter(Boolean);
    if (axioms.some(a=>!allowed.has(a))) throw Error(`${declaration} uses disallowed axioms: ${axioms.join(', ')}`);
    result.push({declaration,axioms});
  }
  return result;
}

export function runVerification(planFile, out, {command = spawnSync} = {}) {
  fs.mkdirSync(out,{recursive:true});
  const plan = JSON.parse(fs.readFileSync(planFile,'utf8'));
  const receipt = {schema:'arc.lean-check/1',request_id:plan.request_id,source_commit:plan.source_commit,
    policy_sha256:plan.policy_sha256,checker_sha256:plan.checker_sha256,archive_sha256:plan.archive_sha256,
    toolchain:plan.policy.toolchain,started_at:new Date().toISOString(),result:'failed',targets:[],checks:{build:false,types:false,axioms:false,kernel_replay:false,external:false}};
  const log = path.join(out,'verification.log');
  fs.writeFileSync(log,'');
  const run = (bin,args,cwd,env=process.env) => {
    fs.appendFileSync(log,`\n$ ${JSON.stringify([bin,...args])}\n`);
    const r = command(bin,args,{cwd,env,encoding:'utf8',maxBuffer:64*1024*1024});
    const output = String(r.stdout ?? '')+String(r.stderr ?? ''); fs.appendFileSync(log,output);
    if (r.error || r.status !== 0) throw Error(`${bin} failed (${r.status ?? r.error?.message}); see verification.log`);
    return output;
  };
  try {
    const archive=path.join(out,'source.tar');
    if (hash(fs.readFileSync(archive)) !== plan.archive_sha256) throw Error('source archive changed');
    const source=fs.mkdtempSync(path.join(out,'.verification-source-'));
    run('tar',['-xf',archive,'-C',source],out);
    const project=path.resolve(source,plan.policy.project);
    if (project !== source && !project.startsWith(source+path.sep)) throw Error('project escapes source snapshot');
    const regular = file => {
      let full=project;
      for (const p of file.split('/')) { full=path.join(full,p); if (fs.lstatSync(full).isSymbolicLink()) throw Error(`symlink verification input ${file}`); }
      if (!fs.statSync(full).isFile()) throw Error(`not a regular file ${file}`);
      return full;
    };
    const protectedCheck = () => {
      for (const [file,expected] of Object.entries(plan.protected_hashes)) if (hash(fs.readFileSync(regular(file))) !== expected) throw Error(`protected file changed: ${file}`);
    };
    protectedCheck();
    if (fs.existsSync(path.join(project,'.lake'))) throw Error('source must not contain a prebuilt .lake directory');
    // Prevent an inherited search path from supplying modules from a different campaign or checkout.
    const env={...process.env};
    for (const key of ['LEAN_PATH','LEAN_SRC_PATH','LEAN_GITHASH','LAKE_PKG_URL_MAP']) delete env[key];
    if (env.SLURM_CPUS_PER_TASK) { env.LEAN_NUM_THREADS=env.SLURM_CPUS_PER_TASK; env.RAYON_NUM_THREADS=env.SLURM_CPUS_PER_TASK; }
    receipt.threads=env.LEAN_NUM_THREADS ?? null;
    const version=run('lake',['env','lean','--version'],project,env).trim();
    const expected=plan.policy.toolchain.split(':v')[1];
    if (!version.includes(`version ${expected},`) && !version.includes(`version ${expected} `)) throw Error(`wrong Lean version: ${version}`);
    receipt.lean_version=version;
    const modules=[...new Set(plan.policy.targets.map(t=>t.module))];
    run('lake',['--keep-toolchain','build',...modules.map(m=>'+'+m)],project,env); receipt.checks.build=true;
    const query=path.join(project,'ArcVerificationQuery.lean');
    if (fs.existsSync(query)) throw Error('reserved checker file already exists');
    const body=modules.map(m=>`import ${m}`).join('\n')+'\n'+plan.policy.targets.map(t=>`#check (${t.declaration} : ${t.type})\n#print axioms ${t.declaration}`).join('\n')+'\n';
    fs.writeFileSync(query,body);
    const output=run('lake',['env','lean','ArcVerificationQuery.lean'],project,env);
    const axioms=parseAxioms(output,plan.policy.targets.map(t=>t.declaration));
    receipt.targets=plan.policy.targets.map(t=>({...t,axioms:axioms.find(a=>a.declaration===t.declaration).axioms}));
    receipt.checks.types=true; receipt.checks.axioms=true;
    if (plan.policy.replay) {
      for (const m of modules) run('lake',['env','lean4checker','--fresh',m],project,env);
      receipt.checks.kernel_replay=true;
    }
    if (plan.policy.external_check) {
      // Coordinator-pinned script, e.g. comparator with independently pinned challenge and --paranoid.
      run('bash',[regular(plan.policy.external_check)],project,{...env,ARC_VERIFICATION_PLAN:path.resolve(planFile),ARC_VERIFICATION_SOURCE:project});
      receipt.checks.external=true;
    }
    protectedCheck();
    receipt.result='passed';
  } catch (err) { receipt.error=err.message; fs.appendFileSync(log,`\nERROR: ${err.message}\n`); }
  receipt.finished_at=new Date().toISOString();
  const tmp=path.join(out,'verification.json.tmp'); fs.writeFileSync(tmp,JSON.stringify(receipt,null,2)+'\n'); fs.renameSync(tmp,path.join(out,'verification.json'));
  return receipt;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode=runVerification(process.argv[2],process.argv[3]).result==='passed'?0:1; }
  catch (err) { console.error(err.message); process.exitCode=1; }
}
