// Writes a hash of every cached file into sw.js, so visitors who already have
// the app offline receive the new version the next time they are online.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function stamp() {
  const swPath = path.join(root, 'sw.js');
  let sw;
  try { sw = await readFile(swPath, 'utf8'); } catch { return '(sw.js not found)'; }
  const list = sw.match(/const SHELL = \[([\s\S]*?)\];/)[1];
  const files = [...list.matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]).concat('data/knowledge_base.json');
  const hash = createHash('sha256').update(sw.replace(/const VERSION = '[^']*'/, ''));
  for (const f of files) {
    try { hash.update(f).update(await readFile(path.join(root, f))); } catch (e) {
      if (f !== 'data/knowledge_base.json') throw new Error(`sw.js lists a missing file: ${f}`);
    }
  }
  const version = hash.digest('hex').slice(0, 12);
  await writeFile(swPath, sw.replace(/const VERSION = '[^']*'/, `const VERSION = '${version}'`));
  return version;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log('Offline cache version:', await stamp());
