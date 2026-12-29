// Turns PDF and PPTX files into text chunks. Used by tools/build-kb.mjs; the
// website itself only loads the finished data/knowledge_base.json.
import { unzipSync, strFromU8 } from '../vendor/fflate.js';

export const CHUNK_WORDS = 200; // target size when a long page has to be split
export const OVERLAP_WORDS = 40;
const MAX_WORDS = 250; // a page up to this size stays in one chunk
const TINY_BODY_WORDS = 6; // title-only slides are joined to the next slide

let pdfjsPromise;
function loadPdfjs() {
  pdfjsPromise ??= import('../vendor/pdf.min.js').then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;
    return lib;
  });
  return pdfjsPromise;
}

export const isSupported = (name) => /\.(pdf|pptx)$/i.test(name);

/** @returns {Promise<{document: object, chunks: object[]}>} */
export async function processFile(name, bytes, onProgress = () => {}) {
  let pages;
  if (/\.pdf$/i.test(name)) pages = await readPdf(bytes, onProgress);
  else if (/\.pptx$/i.test(name)) pages = readPptx(bytes);
  else throw new Error('Only .pdf and .pptx files are supported.');

  pages = removeRepeatedLines(pages).map(tidyPage);
  const id = newId();
  const chunks = chunkPages(pages).map((c, i) => ({ id: `${id}:${i}`, docId: id, file: name, ...c }));
  return {
    document: {
      id,
      name,
      type: /\.pdf$/i.test(name) ? 'pdf' : 'pptx',
      pageCount: pages.length,
      emptyPages: pages.filter((p) => !p.lines.length && !p.heading).length,
      chunkCount: chunks.length,
      addedAt: new Date().toISOString(),
    },
    chunks,
  };
}

function newId() {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/* ---------- PDF ---------- */

async function readPdf(bytes, onProgress) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: bytes, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const { items } = await page.getTextContent();
      pages.push({ page: n, ...linesFromItems(items) });
      page.cleanup();
      onProgress(n, pdf.numPages);
    }
    return pages;
  } catch (err) {
    if (err?.name === 'PasswordException') throw new Error('This PDF is password-protected.');
    if (err?.name === 'InvalidPDFException') throw new Error('This file is not a valid PDF.');
    throw err;
  } finally {
    await task.destroy();
  }
}

function linesFromItems(items) {
  const lines = [];
  let text = '';
  let size = 0;
  const flush = () => {
    if (text.trim()) lines.push({ text, size });
    text = '';
    size = 0;
  };
  let lastY = 0;
  let endX = 0;
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    if (it.str.trim()) {
      const [, , c, d, x, y] = it.transform;
      const h = Math.hypot(c, d);
      // Separate text boxes sometimes follow each other with no line break.
      if (text && Math.abs(y - lastY) > Math.max(size, h) * 0.8) flush();
      else if (text && !/\s$/.test(text) && x - endX > h * 0.25) text += ' ';
      size = Math.max(size, h);
      lastY = y;
      endX = x + it.width;
    }
    text += it.str;
    if (it.hasEOL) flush();
  }
  flush();

  // The slide title is normally the largest text on the page.
  const wordy = lines.filter((l) => (l.text.match(/\p{L}/gu) || []).length >= 3);
  const max = Math.max(0, ...wordy.map((l) => l.size));
  const typical = median(lines.map((l) => l.size));
  const isTitle = (l) => l.size >= max * 0.97 && l.size <= max * 1.03;
  const start = lines.findIndex((l) => wordy.includes(l) && isTitle(l));
  let heading = '';
  if (start >= 0 && (max > typical * 1.12 || lines.length === 1)) {
    let end = start;
    while (end < lines.length && isTitle(lines[end])) end++;
    const joined = clean(lines.slice(start, end).map((l) => l.text).join(' '));
    if (countWords(joined) <= 16) {
      heading = joined;
      lines.splice(start, end - start);
    }
  }
  return { heading, lines: lines.map((l) => l.text) };
}

const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);

/* ---------- PPTX (a zip of XML files) ---------- */

function readPptx(bytes) {
  let zip;
  try {
    zip = unzipSync(bytes, { filter: (f) => /^ppt\/.*\.(xml|rels)$/.test(f.name) });
  } catch {
    throw new Error('This file is not a valid .pptx presentation.');
  }
  const read = (p) => (zip[p] ? strFromU8(zip[p]) : '');
  const presentation = read('ppt/presentation.xml');
  if (!presentation) throw new Error('This file is not a valid .pptx presentation.');

  const rels = readRels(read('ppt/_rels/presentation.xml.rels'), 'ppt/');
  const order = [...presentation.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)].map((m) => rels.get(m[1])?.target);

  return order.filter(Boolean).map((path, i) => {
    const xml = read(path).replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');
    let heading = '';
    const lines = [];
    const shapes = [...xml.matchAll(/<p:(sp|graphicFrame)\b[\s\S]*?<\/p:\1>/g)]
      .map((m) => m[0])
      .filter((shape) => /<a:t[ >]/.test(shape) && !/<p:ph\b[^>]*type="(sldNum|ftr|dt)"/.test(shape));
    for (const shape of byColumn(shapes)) {
      const paras = /<a:tr\b/.test(shape) ? tableRows(shape) : paragraphs(shape);
      if (!heading && /<p:ph\b[^>]*type="(title|ctrTitle)"/.test(shape)) heading = clean(paras.join(' '));
      else lines.push(...paras);
    }
    const slideRels = readRels(read(path.replace(/([^/]+)$/, '_rels/$1.rels')), path.replace(/[^/]+$/, ''));
    for (const { type, target } of slideRels.values()) {
      if (type.endsWith('/diagramData')) lines.push(...paragraphs(read(target)));
      if (type.endsWith('/notesSlide')) lines.push(...speakerNotes(read(target)));
    }
    if (!heading) {
      // Many decks use plain text boxes for titles, so take the first real line.
      const first = lines.findIndex((l) => (l.match(/\p{L}/gu) || []).length >= 4);
      if (first >= 0 && countWords(lines[first]) <= 14) heading = clean(lines.splice(first, 1)[0]);
    }
    return { page: i + 1, heading, lines, paragraphs: true };
  });
}

// Card layouts list all the titles first and then all the descriptions. When two
// neighbouring rows of boxes line up, read them column by column instead.
function byColumn(shapes) {
  const boxes = shapes.map((xml) => {
    const m = xml.match(/<a:off x="(-?\d+)" y="(-?\d+)"/);
    return { xml, x: m ? +m[1] : NaN, y: m ? +m[2] : NaN };
  });
  const close = (a, b) => Math.abs(a - b) < 200000; // about half a centimetre
  const out = [];
  for (let i = 0; i < boxes.length; ) {
    let n = 1;
    while (i + n < boxes.length && close(boxes[i].y, boxes[i + n].y) && boxes[i + n].x > boxes[i + n - 1].x) n++;
    const top = boxes.slice(i, i + n);
    const below = boxes.slice(i + n, i + 2 * n);
    const aligned = n > 1 && below.length === n && below.every((b, k) => close(b.x, top[k].x) && close(b.y, below[0].y) && b.y > top[k].y);
    if (aligned) {
      top.forEach((t, k) => out.push(t.xml, below[k].xml));
      i += 2 * n;
    } else {
      out.push(...top.map((t) => t.xml));
      i += n;
    }
  }
  return out;
}

const tableRows = (xml) =>
  [...xml.matchAll(/<a:tr\b[\s\S]*?<\/a:tr>/g)]
    .map(([row]) => [...row.matchAll(/<a:tc\b[\s\S]*?<\/a:tc>/g)].map(([cell]) => paragraphs(cell).join(' ')).filter(Boolean).join(' | '))
    .filter(Boolean);

function speakerNotes(xml) {
  const body = [...xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)].map((m) => m[0]).filter((s) => /<p:ph\b[^>]*type="body"/.test(s));
  const text = body.flatMap(paragraphs);
  return countWords(text.join(' ')) >= 4 ? ['Notes: ' + text[0], ...text.slice(1)] : [];
}

function paragraphs(xml) {
  return [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>|<a:p [^>]*>([\s\S]*?)<\/a:p>/g)]
    .map((m) => {
      const body = (m[1] ?? m[2]).replace(/<a:(br|tab)\b[^>]*>/g, '<a:t> </a:t>');
      return [...body.matchAll(/<(a|m):t(?: [^>]*)?>([^<]*)<\/\1:t>/g)].map((t) => decodeXml(t[2])).join('');
    })
    .filter((t) => t.trim());
}

function readRels(xml, base) {
  const map = new Map();
  for (const [tag] of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const attr = (n) => tag.match(new RegExp(`\\b${n}="([^"]*)"`))?.[1] ?? '';
    const target = attr('Target');
    const url = target.startsWith('/') ? target.slice(1) : new URL(target, 'http://x/' + base).pathname.slice(1);
    map.set(attr('Id'), { type: attr('Type'), target: decodeURIComponent(url) });
  }
  return map;
}

function decodeXml(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return s.replace(/&(#x?[\da-f]+|\w+);/gi, (whole, e) => {
    if (e[0] !== '#') return named[e] ?? whole;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/* ---------- Cleaning ---------- */

const BULLET = /^\s*(?:[•●⚫▪■□◦‣⁃∙·○◆❖➢➤✓►\uE000-\uF8FF]|[–—-](?=\s)|o(?=\s+\p{L}))\s*/u;

const countWords = (s) => (s.match(/\S+/g) || []).length;

function clean(s) {
  return s
    .normalize('NFKC')
    .replace(/[\uE000-\uF8FF]/g, ' ')
    .replace(/[\u0000-\u0008\u000b-\u001f\u00ad\u200b-\u200f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Footers such as "Multimedia Systems 12" repeat on many pages and only add noise.
function removeRepeatedLines(pages) {
  const key = (l) => clean(l).toLowerCase().replace(/\d+/g, '').replace(/\s+/g, ' ').trim();
  const seen = new Map();
  for (const p of pages) for (const k of new Set(p.lines.map(key))) if (k) seen.set(k, (seen.get(k) || 0) + 1);
  const limit = Math.max(4, pages.length * 0.12);
  return pages.map((p) => ({
    ...p,
    lines: p.lines.filter((l) => {
      const c = clean(l);
      const pageNumber = /^\d{1,4}$/.test(c) && Math.abs(Number(c) - p.page) <= 1;
      return c && !pageNumber && !c.includes('‹#›') && !((seen.get(key(l)) || 0) >= limit);
    }),
  }));
}

// Re-joins bullets and sentences that were wrapped over several lines.
function tidyPage(p) {
  const out = [];
  let pendingBullet = false;
  for (const raw of p.lines) {
    const isBullet = BULLET.test(raw);
    const text = clean(raw.replace(BULLET, ''));
    if (!text) {
      pendingBullet ||= isBullet;
      continue;
    }
    const prev = out.at(-1);
    const wraps =
      prev && !p.paragraphs && !isBullet && !pendingBullet && !/[.!?:;]$/.test(prev) &&
      !/^\(?[a-z0-9]{1,2}[.)]\s/i.test(text) &&
      (/^[a-z(,]/.test(text) || (prev.startsWith('• ') && prev.length > 32));
    if (wraps) out[out.length - 1] = /[a-z]-$/.test(prev) ? prev + text : `${prev} ${text}`;
    else out.push(isBullet || pendingBullet ? `• ${text}` : text);
    pendingBullet = false;
  }
  return { ...p, lines: out };
}

/* ---------- Chunking ---------- */

export function chunkPages(pages) {
  const chunks = [];
  let carry = null; // a title-only page waiting for its content page
  for (const p of pages) {
    let { page, heading, lines } = p;
    if (!heading && !lines.length) continue;
    if (carry) {
      // Keep the section title as context, but let this page's own title win.
      const context = [carry.heading, ...carry.lines].filter((l) => l && l !== heading);
      lines = heading ? [...context, ...lines] : [...context.slice(1), ...lines];
      heading ||= context[0] || '';
      page = carry.page;
      carry = null;
    }
    if (countWords(lines.join(' ')) < TINY_BODY_WORDS && p !== pages.at(-1) && p.page - page < 3) {
      carry = { page, heading, lines };
      continue;
    }
    for (const part of splitLines(lines)) {
      chunks.push({ page, pageEnd: p.page, heading, text: part.join('\n') });
    }
  }
  if (carry) chunks.push({ page: carry.page, pageEnd: carry.page, heading: carry.heading, text: carry.lines.join('\n') });
  return chunks;
}

function splitLines(lines) {
  if (countWords(lines.join(' ')) <= MAX_WORDS) return [lines];
  // Break very long paragraphs into sentences so chunks can end cleanly.
  const units = lines.flatMap((l) => (countWords(l) > 60 ? l.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)|[.!?]+/g).map((s) => s.trim()).filter(Boolean) : [l]));
  const parts = [];
  let current = [];
  let size = 0;
  for (const u of units) {
    const w = countWords(u);
    if (size && size + w > CHUNK_WORDS) {
      parts.push(current);
      const overlap = [];
      let o = 0;
      for (let i = current.length - 1; i >= 0 && o + countWords(current[i]) <= OVERLAP_WORDS; i--) {
        overlap.unshift(current[i]);
        o += countWords(current[i]);
      }
      current = overlap;
      size = o;
    }
    current.push(u);
    size += w;
  }
  if (current.length) parts.push(current);
  return parts;
}
