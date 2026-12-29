// Copies the browser builds of the libraries out of node_modules into vendor/,
// so the site never needs a CDN. Files are renamed .mjs -> .js because some
// static hosts serve .mjs with the wrong MIME type.
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = {
  'pdfjs-dist/legacy/build/pdf.min.mjs': 'pdf.min.js',
  'pdfjs-dist/legacy/build/pdf.worker.min.mjs': 'pdf.worker.min.js',
  'pdfjs-dist/LICENSE': 'LICENSE-pdfjs.txt',
  'minisearch/dist/es/index.js': 'minisearch.js',
  'minisearch/LICENSE.txt': 'LICENSE-minisearch.txt',
  'fflate/esm/browser.js': 'fflate.js',
  'fflate/LICENSE': 'LICENSE-fflate.txt',
};
await mkdir(path.join(root, 'vendor'), { recursive: true });
for (const [from, to] of Object.entries(files)) {
  await copyFile(path.join(root, 'node_modules', from), path.join(root, 'vendor', to));
  console.log('vendor/' + to);
}
