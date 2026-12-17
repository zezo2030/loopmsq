import assert from 'node:assert/strict';
import { readFile, readdir, lstat, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFile(join(root, path), 'utf8');

async function filesAt(path) {
  const files = [];
  for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
    const relative = `${path}/${entry.name}`;
    assert(!(await lstat(join(root, relative))).isSymbolicLink(),
      `Non-portable link: ${relative}. Reinstall with --copy.`);
    if (entry.isDirectory()) files.push(...await filesAt(relative));
    else files.push(relative);
  }
  return files.sort();
}

async function validate() {
  const lock = JSON.parse(await read('skills-lock.json'));
  assert([1, 2].includes(lock.version), 'Unsupported skills lock version'); // skills CLI writes v2 with the same skills map
  const names = Object.keys(lock.skills)
    .filter(name => lock.skills[name].source === 'mattpocock/skills');
  assert(names.length > 0, 'No skills installed');
  let compared = 0;
  for (const name of names) {
    const entry = lock.skills[name];
    assert.match(entry.computedHash, /^[a-f0-9]{64}$/, `Invalid recorded hash: ${name}`);
    const canonical = `.agents/skills/${name}`;
    const claude = `.claude/skills/${name}`;
    for (const folder of [canonical, claude]) {
      assert(!(await lstat(join(root, folder))).isSymbolicLink(),
        `Non-portable skill directory: ${folder}`);
    }
    const paths = await filesAt(canonical);
    const copies = await filesAt(claude);
    assert(paths.includes(`${canonical}/SKILL.md`), `Missing skill entry point: ${name}`);
    assert.deepEqual(paths.map(p => p.slice(canonical.length)),
      copies.map(p => p.slice(claude.length)), `Incomplete skill copy: ${name}`);
    for (const path of paths) {
      const copy = claude + path.slice(canonical.length);
      assert((await readFile(join(root, path))).equals(await readFile(join(root, copy))),
        `Different skill copies: ${path} / ${copy}`);
      compared++;
    }
  }
  console.log(`PASS: ${names.length} portable skill installations, ${compared} matching files per agent.`);

  // Validate our entry point and the files its core routing depends on.
  const skill = await read('.claude/skills/factory/SKILL.md');
  assert.match(skill, /^---\r?\nname: factory\r?\ndescription: .+\r?\n---/);
  const dependencies = [
    'factory/skill-policy.md', '.claude/skills/factory/github.md',
    '.claude/skills/factory/setup.md', '.claude/skills/factory/run.md',
    '.claude/skills/factory/assets/project.json',
    'docs/agents/issue-tracker.md', 'docs/agents/triage-labels.md',
    'docs/agents/domain.md',
  ];
  let instructionFile;
  for (const candidate of ['CLAUDE.md', 'AGENTS.md']) {
    try { await access(join(root, candidate)); instructionFile = candidate; break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  assert(instructionFile, 'Setup needs root CLAUDE.md or AGENTS.md with application commands');
  dependencies.push(instructionFile);
  for (const name of ['codebase-design', 'domain-modeling', 'tdd', 'diagnosing-bugs',
    'code-review', 'pr', 'grilling', 'writing-for-agents', 'setup-matt-pocock-skills']) {
    assert(names.includes(name), `Missing routed skill: ${name}`);
  }
  for (const path of dependencies) assert((await read(path)).trim(), `Empty file: ${path}`);
  const agents = (await readdir(join(root, '.claude/agents'))).filter(p => p.endsWith('.md'));
  for (const name of agents) {
    const text = await read(`.claude/agents/${name}`);
    assert.match(text, /^---\r?\nname: [a-z-]+\r?\ndescription: /, `Invalid agent: ${name}`);
  }
  console.log(`PASS: factory entry point, ${agents.length} agent definitions and setup dependencies.`);

  // Historical data must still be consumable by the unchanged dashboard.
  const html = await read('factory/dashboard.html');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert(script, 'Dashboard script not found');
  new Script(script, { filename: 'dashboard.html' });
  const stages = new Set(['spec', 'build', 'review', 'approve', 'merged', 'needs-human']);
  const roles = ['security', 'ux', 'ui', 'code'];
  const jobs = (await readdir(join(root, 'factory/jobs'), { withFileTypes: true }))
    .filter(entry => entry.isDirectory());
  for (const entry of jobs) {
    const path = `factory/jobs/${entry.name}`;
    const job = JSON.parse(await read(`${path}/job.json`));
    assert.equal(job.id, entry.name);
    assert(stages.has(job.stage), `Unknown dashboard stage: ${job.stage}`);
    assert(Number.isInteger(job.round) && job.round >= 0, `Invalid review round: ${job.id}`);
    for (const role of roles) {
      assert(['PASS', 'CHANGES', 'pending'].includes(job.reviews[role]),
        `Unknown ${role} verdict: ${job.id}`);
      if (job.round > 0 && job.reviews[role] !== 'pending') {
        const report = await read(`${path}/round-${job.round}/review-${role}.md`);
        assert.equal(report.split(/\r?\n/)[0], `VERDICT: ${job.reviews[role]}`,
          `State/report mismatch: ${job.id}/${role}`);
      }
    }
  }
  console.log(`PASS: dashboard JavaScript parses; ${jobs.length} jobs match the dashboard contract.`);
}

validate().catch(error => {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
});
