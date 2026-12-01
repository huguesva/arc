// File-based mathematical records. Source and dependency revisions are explicit; derived validity is never worker-owned.
import fs from 'node:fs';
import path from 'node:path';
import {git, treeEntry} from './git.mjs';
import {sha256, readJson, writeJson, listDir, readJsonl} from './fsutil.mjs';

const ID = /^C\d+$/;
const HASH = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const string = v => typeof v === 'string' && v.trim().length > 0;
export const relativeFile = v => string(v) && !path.isAbsolute(v) && v.split('/').every(p => p && p !== '..' && p !== '.') && !v.includes('\\');
const strings = v => Array.isArray(v) && v.every(string);
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export const revisionOf = record => sha256(canonical(record));
export const knowledgeDir = c => path.join(c.paths.worktree, 'knowledge', 'claims');

export function validateKnowledge(r, fileId) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return ['claim must be an object'];
  const errors = [];
  const allowed = ['schema', 'id', 'title', 'kind', 'statement', 'assumptions', 'status', 'source_commit', 'proof_paths', 'dependencies', 'evidence', 'references', 'ext'];
  for (const k of Object.keys(r)) if (!allowed.includes(k)) errors.push(`unknown field ${k}`);
  if (r.schema !== 'arc.claim/1') errors.push('schema must be arc.claim/1');
  if (!ID.test(r.id ?? '') || (fileId && fileId !== r.id)) errors.push('id must be C<number> and match the filename');
  for (const k of ['title', 'statement']) if (!string(r[k])) errors.push(`${k} is required`);
  if (!['definition', 'lemma', 'theorem', 'conjecture', 'counterexample', 'observation', 'strategy', 'reference'].includes(r.kind)) errors.push('invalid kind');
  if (!['open', 'candidate', 'established', 'refuted', 'superseded'].includes(r.status)) errors.push('invalid research status');
  if (!strings(r.assumptions)) errors.push('assumptions must be an array of strings (possibly empty)');
  if (!COMMIT.test(r.source_commit ?? '')) errors.push('source_commit must be a full commit');
  if (!Array.isArray(r.proof_paths) || !r.proof_paths.every(relativeFile)) errors.push('proof_paths must be relative file paths');
  if (!Array.isArray(r.dependencies) || !r.dependencies.every(d => d && ID.test(d.id ?? '') && HASH.test(d.revision ?? '') && Object.keys(d).every(k => ['id', 'revision'].includes(k)))) errors.push('dependencies must contain {id, revision}');
  if (Array.isArray(r.dependencies) && new Set(r.dependencies.map(d => d?.id)).size !== r.dependencies.length) errors.push('duplicate dependencies');
  if (!Array.isArray(r.evidence) || !r.evidence.every(e => e && /^[a-z][a-z0-9-]{0,63}$/.test(e.request ?? '') && relativeFile(e.path) && Object.keys(e).every(k => ['request', 'path'].includes(k)))) errors.push('evidence must contain {request, path}');
  if (r.references !== undefined && (!Array.isArray(r.references) || !r.references.every(e => e && string(e.url) && string(e.locator) && string(e.note)))) errors.push('references must contain url, locator and note');
  return errors;
}

// No symlinks: artifacts must refer to files under the controller-owned request directory.
export function evidenceFile(root, relative) {
  if (!relativeFile(relative)) throw Error('unsafe evidence path');
  let full = root;
  if (fs.lstatSync(root).isSymbolicLink()) throw Error('symlink artifact directory');
  for (const part of relative.split('/')) {
    full = path.join(full, part);
    if (fs.lstatSync(full).isSymbolicLink()) throw Error('symlink evidence');
  }
  if (!fs.statSync(full).isFile()) throw Error('evidence must be a regular file');
  return full;
}

export function inspectEvidence(c, e) {
  try {
    const root = path.join(c.paths.artifacts, e.request);
    const record = readJson(path.join(c.paths.state, 'requests', `${e.request}.json`));
    if (!record || record.status !== 'finished' || record.slurm_state !== 'COMPLETED' || record.withdrawn) throw Error('request has not completed successfully');
    const execution = readJson(evidenceFile(root, 'execution.json'));
    if (execution.exit_code !== 0 || String(execution.job_id) !== String(record.job_id)) throw Error('execution does not match successful job');
    const output = execution.outputs?.find(o => o.path === e.path);
    if (!output?.sha256) throw Error('output has no file hash in execution receipt');
    const full = evidenceFile(root, e.path);
    const hash = sha256(fs.readFileSync(full));
    if (hash !== output.sha256) throw Error('output changed after execution');
    const provenance = fs.existsSync(path.join(root,'provenance.json')) ? sha256(fs.readFileSync(evidenceFile(root,'provenance.json'))) : null;
    const plan = e.path === 'verification.json' && fs.existsSync(path.join(root,'verification-plan.json'))
      ? sha256(fs.readFileSync(evidenceFile(root,'verification-plan.json'))) : null;
    return {request: e.request, path: e.path, sha256: hash, provenance_sha256: provenance, plan_sha256: plan, valid: true};
  } catch (err) { return {...e, valid: false, error: err.message}; }
}

export function loadKnowledge(c) {
  const entries = listDir(knowledgeDir(c)).filter(f => f.endsWith('.json') && !f.includes('.tmp'));
  const items = entries.map(file => {
    const id = file.slice(0, -5);
    let record = null, raw = '', issues = [], sources = [];
    try {
      const full = evidenceFile(knowledgeDir(c), file);
      raw = fs.readFileSync(full, 'utf8'); record = JSON.parse(raw);
      issues = validateKnowledge(record, id);
      if (!issues.length) for (const p of record.proof_paths) {
        const entry = treeEntry(c.config.repo, record.source_commit, p);
        if (!entry || entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode)) throw Error(`missing regular proof file ${p} at ${record.source_commit}`);
        const text = git(c.config.repo, ['show', `${record.source_commit}:${p}`]);
        sources.push({path: p, sha256: sha256(text), text});
      }
      // Validate even conjectures with no proof files against an existing immutable source commit.
      if (!issues.length) git(c.config.repo, ['cat-file', '-e', `${record.source_commit}^{commit}`]);
    } catch (err) { issues.push(`invalid record: ${err.message}`); }
    const revision = record ? revisionOf(record) : sha256(raw);
    const evidence = !issues.length ? record.evidence.map(e => inspectEvidence(c, e)) : [];
    for (const e of evidence) if (!e.valid) issues.push(`${e.request}/${e.path}: ${e.error}`);
    return {id, title: record?.title ?? file, record, revision, sources, evidence, issues,
      superseded: record?.status === 'superseded', research_status: record?.status ?? 'invalid', kind: record?.kind ?? null};
  });
  const byId = new Map(items.map(item => [item.id, item]));
  const audits = readJson(path.join(c.paths.state, 'claims.json'), {audits: {}}).audits ?? {};
  const reviews = Object.fromEntries(readJsonl(c.paths.reviews).map(r => [r.claim, r]));
  const visited = new Set(), active = new Set();
  function resolve(item) {
    if (visited.has(item.id)) return item.hash;
    if (active.has(item.id)) return `cycle:${item.id}`;
    active.add(item.id);
    const dependencies = [];
    for (const d of Array.isArray(item.record?.dependencies) ? item.record.dependencies : []) {
      if (!d || typeof d.id !== 'string') continue;
      const dep = byId.get(d.id);
      if (!dep) { item.issues.push(`missing dependency ${d.id}`); dependencies.push([d.id, 'missing']); continue; }
      const cycle = active.has(dep.id);
      const hash = resolve(dep);
      dependencies.push([d.id, hash]);
      if (cycle) item.issues.push(`dependency cycle through ${d.id}`);
      if (dep.revision !== d.revision) item.issues.push(`dependency ${d.id} revision changed`);
      const audit = audits[dep.id], review = reviews[dep.id];
      if ((audit?.hash === hash && audit.verdict === 'unsupported') ||
          (review?.hash === hash && ['reject', 'needs-more'].includes(review.verdict))) item.issues.push(`dependency ${d.id} has an unresolved negative review`);
      if (dep.issues.length || ['refuted', 'superseded'].includes(dep.research_status)) item.issues.push(`dependency ${d.id} is invalid, refuted or superseded`);
      // An open/candidate premise is allowed, but remains explicit; it does not become a proved lemma.
    }
    active.delete(item.id);
    item.hash = revisionOf({revision: item.revision, sources: item.sources.map(({path, sha256}) => ({path, sha256})), dependencies, evidence: item.evidence, issues: item.issues});
    item.text = `### ${item.id} — ${item.title}\nRevision: ${item.revision}\nResearch status (worker assertion): ${item.research_status}\nStatement: ${item.record?.statement ?? '(invalid)'}\nAssumptions: ${JSON.stringify(item.record?.assumptions ?? [])}\nSource: ${item.record?.source_commit ?? '?'}; ${item.sources.map(s => s.path).join(', ')}\nDependencies: ${JSON.stringify(item.record?.dependencies ?? [])}\nEvidence: ${JSON.stringify(item.evidence)}\nReferences: ${JSON.stringify(item.record?.references ?? [])}\nIssues: ${item.issues.join('; ') || 'none'}\nExact proof snapshot: ${path.join(c.paths.state, 'knowledge', `${item.hash}.json`)}`;
    visited.add(item.id);
    return item.hash;
  }
  for (const item of items) resolve(item);
  return items;
}

// Called only by the controller. Immutable, self-contained proof snapshots survive later working-copy changes.
export function snapshotKnowledge(c, claims) {
  for (const cl of claims) if (cl.revision) {
    const file = path.join(c.paths.state, 'knowledge', `${cl.hash}.json`);
    if (!fs.existsSync(file)) writeJson(file, {schema: 'arc.knowledge-snapshot/1', ...cl});
  }
}
