import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectFiles, installFiles } from './files.mjs';

export const skillRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function installSkill({ source = skillRoot, root, agent = 'both' }) {
  if (!['both', 'claude-code', 'codex'].includes(agent)) throw new Error('Unknown agent');
  const entries = await collectFiles(source);
  const destinations = [];
  if (agent !== 'codex') destinations.push(join(root, '.claude', 'skills', 'factory'));
  if (agent !== 'claude-code') destinations.push(join(root, '.agents', 'skills', 'factory'));
  const results = [];
  for (const destination of destinations) {
    if (resolve(source) === resolve(destination)) {
      results.push({ target: destination, written: 0, source: true });
    } else results.push(await installFiles(destination, entries, '.factory-skill-install.json'));
  }
  return results;
}

export async function main(args = process.argv.slice(2)) {
  let root, global = false, agent = 'both';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--global') global = true;
    else if (args[i] === '--project' && args[i + 1]) root = resolve(args[++i]);
    else if (args[i] === '--agent' && args[i + 1]) agent = args[++i];
    else throw new Error('Usage: install.mjs (--global | --project PATH) [--agent both|claude-code|codex]');
  }
  if (global === Boolean(root)) throw new Error('Choose exactly one of --global or --project PATH');
  console.log(JSON.stringify(await installSkill({ root: global ? homedir() : root, agent }), null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
