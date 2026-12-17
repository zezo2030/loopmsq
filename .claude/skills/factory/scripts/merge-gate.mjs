import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkApproval(job, approval, live) {
  const fail = reason => ({ allowed: false, reason });
  if (job.stage !== 'needs-human' || !['merge-approval', 'merge-checks'].includes(job.blockedAt)) {
    return fail('Job is not waiting at the human merge gate');
  }
  if (!['security', 'ux', 'ui', 'code'].every(role => job.reviews?.[role] === 'PASS')) {
    return fail('All four reviews must pass');
  }
  if (!approval || approval.approvedBy !== 'user' || !approval.request?.trim() ||
      !Number.isFinite(Date.parse(approval.approvedAt))) return fail('Explicit human approval is missing');
  if (!job.humanApproval) return fail('Human approval has been invalidated');
  for (const [field, jobField] of [['prUrl', 'prUrl'], ['headSha', 'reviewedHead'], ['baseSha', 'baseSha']]) {
    if (!live[field] || live[field] !== job[jobField] || approval[field] !== live[field] ||
        job.humanApproval[field] !== live[field]) return fail(`${field} changed; review and approval must be renewed`);
  }
  if (approval.round !== job.round || job.humanApproval.round !== job.round) return fail('Review round changed');
  return { allowed: true, reason: 'Human approval matches; GitHub checks and protections must still pass' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), values = {};
  for (let i = 0; i < args.length; i += 2) values[args[i]] = args[i + 1];
  try {
    if (!values['--job'] || !values['--head'] || !values['--base'] || !values['--pr']) {
      throw new Error('Usage: merge-gate.mjs --job PATH --head SHA --base SHA --pr URL');
    }
    const job = JSON.parse(await readFile(join(values['--job'], 'job.json'), 'utf8'));
    const approval = JSON.parse(await readFile(join(values['--job'], 'approval.json'), 'utf8'));
    const result = checkApproval(job, approval, { headSha: values['--head'], baseSha: values['--base'], prUrl: values['--pr'] });
    console.log(JSON.stringify(result));
    if (!result.allowed) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
