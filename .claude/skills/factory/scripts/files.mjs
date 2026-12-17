import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export const hash = content => createHash('sha256').update(content).digest('hex');

async function optionalRead(path) {
  try { return await readFile(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function checkedPath(root, name) {
  if (isAbsolute(name) || name.split(/[\\/]/).some(p => p === '..' || p === '')) {
    throw new Error(`Invalid installation path: ${name}`);
  }
  const dest = resolve(root, name);
  if (relative(root, dest).startsWith('..')) throw new Error(`Path escapes target: ${name}`);
  // Reject links in existing ancestors, including the target root itself.
  for (let path = dest; ; path = dirname(path)) {
    try {
      if ((await lstat(path)).isSymbolicLink()) throw new Error(`Linked installation path: ${path}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (path === dirname(path)) break;
  }
  return dest;
}

export async function collectFiles(root, prefix = '') {
  const result = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    if (entry.name === '.factory-skill-install.json') continue;
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Package contains a link: ${name}`);
    if (entry.isDirectory()) result.push(...await collectFiles(root, name));
    else result.push({ path: name, content: await readFile(join(root, name), 'utf8') });
  }
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

export async function installFiles(target, entries, marker) {
  const root = resolve(target);
  const markerPath = await checkedPath(root, marker);
  const previousBytes = await optionalRead(markerPath);
  const previous = previousBytes ? JSON.parse(previousBytes).files : {};
  const plan = [], preserved = [], conflicts = [], hashes = { ...previous };
  const names = new Set();
  for (const entry of entries) {
    if (names.has(entry.path) || entry.path === marker) throw new Error(`Duplicate path: ${entry.path}`);
    names.add(entry.path);
    const dest = await checkedPath(root, entry.path);
    const existing = await optionalRead(dest);
    const nextHash = hash(entry.content);
    if (existing && hash(existing) !== nextHash) {
      if (entry.preserve) { preserved.push(entry.path); continue; }
      if (hash(existing) !== previous[entry.path]) { conflicts.push(entry.path); continue; }
    }
    hashes[entry.path] = nextHash;
    if (!existing || hash(existing) !== nextHash) plan.push({ ...entry, dest });
  }
  if (conflicts.length) throw new Error(`Local edits preserved; resolve conflicts before installing: ${conflicts.join(', ')}`);
  for (const entry of plan) {
    await mkdir(dirname(entry.dest), { recursive: true });
    await writeFile(entry.dest, entry.content, 'utf8');
  }
  await mkdir(dirname(markerPath), { recursive: true });
  await writeFile(markerPath, JSON.stringify({ version: 1, files: hashes }, null, 2) + '\n');
  return { target: root, written: plan.length, preserved };
}
