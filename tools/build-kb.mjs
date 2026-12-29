// Pre-builds data/knowledge_base.json from PDF/PPTX files or folders.
//   npm run build-kb -- "E:\my course\slides" "C:\another\file.pdf"
// With no arguments it reads the ./source-files folder.
import { readFile, readdir, stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processFile, isSupported } from '../js/extract.js';
import { makeKnowledgeBase } from '../js/kb-format.js';
import { stamp } from './stamp-sw.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const inputs = process.argv.slice(2);
if (!inputs.length) inputs.push(path.join(root, 'source-files'));

const files = [];
for (const input of inputs) {
  let info;
  try {
    info = await stat(input);
  } catch {
    console.error(`Not found: ${input}`);
    process.exit(1);
  }
  if (info.isDirectory()) {
    for (const f of (await readdir(input)).sort()) if (isSupported(f) && !f.startsWith('~$')) files.push(path.join(input, f));
  } else if (isSupported(input)) files.push(input);
  else console.warn(`Skipped (only .pdf and .pptx are supported): ${input}`);
}
if (!files.length) {
  console.error('No .pdf or .pptx files found.');
  process.exit(1);
}

const documents = [];
const chunks = [];
let failed = 0;
for (const file of files) {
  const name = path.basename(file);
  try {
    const result = await processFile(name, new Uint8Array(await readFile(file)));
    documents.push(result.document);
    chunks.push(...result.chunks);
    const { pageCount, chunkCount, emptyPages } = result.document;
    console.log(`${name}: ${pageCount} pages, ${chunkCount} chunks${emptyPages ? `, ${emptyPages} pages with no readable text` : ''}`);
  } catch (err) {
    failed++;
    console.error(`FAILED ${name}: ${err.message}`);
  }
}
if (!documents.length) process.exit(1);

await mkdir(path.join(root, 'data'), { recursive: true });
const json = JSON.stringify(makeKnowledgeBase(documents, chunks));
await writeFile(path.join(root, 'data', 'knowledge_base.json'), json);
console.log(`\nWrote data/knowledge_base.json: ${documents.length} files, ${chunks.length} chunks, ${(json.length / 1024).toFixed(0)} KB`);
console.log(`Offline cache version: ${await stamp()}`);
if (failed) process.exitCode = 1;
