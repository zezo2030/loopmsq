import { readFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFiles } from './files.mjs';
import { skillRoot, installSkill } from './install.mjs';

export async function bootstrap(project) {
  const root = resolve(project);
  const bundle = JSON.parse(await readFile(join(skillRoot, 'assets/project.json'), 'utf8'));
  if (bundle.version !== 1) throw new Error('Unsupported factory asset version');
  const result = await installFiles(root, bundle.files, 'factory/installation.json');
  await mkdir(join(root, 'factory/jobs'), { recursive: true });
  const skills = await installSkill({ root });
  return { ...result, skills, next: 'Complete setup.md: project instructions, dependencies, GitHub and validation.' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--project') {
    console.error('Usage: bootstrap.mjs --project PATH'); process.exitCode = 1;
  } else bootstrap(args[1]).then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
