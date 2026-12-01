// Read-only auditors propose jobs in their report. Only the controller publishes request files.
import path from 'node:path';
import {readText, writeJson, sha256} from './fsutil.mjs';
import {validateRequest} from './request.mjs';

export const isAuditRequest = r => !!r.request?.ext?.arc_audit;

// Stable ids make harvesting the same turn after a controller crash idempotent. Never overwrite a request.
export function publishAuditRequests(c, name, report) {
  const receipts = [];
  const blocks = [...report.matchAll(/^```arc-request\s*\n([\s\S]*?)^```\s*$/gm)];
  for (const [index, block] of blocks.entries()) {
    const id = `audit-${name.replace(/^auditor-/, '')}-${index + 1}`;
    let request;
    try {
      if (!c.config.auditor?.requests) throw Error('auditor.requests is not enabled');
      const proposed = JSON.parse(block[1]);
      if (!proposed || typeof proposed !== 'object' || Array.isArray(proposed)) throw Error('request must be a JSON object');
      if ('id' in proposed) throw Error('omit id; the controller assigns audit request ids');
      const errors = validateRequest({...proposed, id});
      if (errors.length) throw Error(errors.join('; '));
      request = {...proposed, id, ext: {...proposed.ext, arc_audit: {turn: name, report_sha256: sha256(report)}}};
    } catch (err) {
      receipts.push({id, error: err.message});
      continue;
    }
    const file = path.join(c.paths.requests, `${id}.json`);
    const text = JSON.stringify(request, null, 2) + '\n';
    const previous = readText(file);
    if (previous !== null && previous !== text) {
      receipts.push({id, error: 'request id already exists with different content; nothing overwritten'});
      continue;
    }
    if (previous === null) writeJson(file, request);
    receipts.push({id, status: 'published', request_sha256: sha256(text)});
  }
  // IO errors escape so a later harvest retries; malformed proposals are durable feedback, not failed turns.
  writeJson(path.join(c.paths.turns, `${name}.requests.json`), receipts);
  return receipts;
}
