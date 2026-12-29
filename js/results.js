// Builds the answer area. Everything goes in as text nodes, never as HTML,
// so nothing inside an uploaded or imported file can run as code.
import { tokenize } from './text.js';

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'list') node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function highlighted(text, matched) {
  const out = [];
  let at = 0;
  for (const t of tokenize(text)) {
    if (!t.terms.some((x) => matched.has(x))) continue;
    if (t.start > at) out.push(text.slice(at, t.start));
    out.push(el('mark', {}, t.raw));
    at = t.end;
  }
  out.push(text.slice(at));
  return out;
}

const pages = (c) => (c.pageEnd > c.page ? `${c.page}–${c.pageEnd}` : c.page);
const where = (c) => `${/\.pptx$/i.test(c.file) ? 'Slide' : 'Page'} ${pages(c)}`;

const EXCERPT_LINES = 9;

function passage({ chunk, lines, best, matched }) {
  const body = el('div', { class: 'passage' });
  let from = 0;
  let to = lines.length;
  if (lines.length > EXCERPT_LINES + 2) {
    from = Math.max(0, Math.min((best?.[0] ?? 0) - 2, lines.length - EXCERPT_LINES));
    to = Math.min(lines.length, Math.max(from + EXCERPT_LINES, best?.[1] ?? 0));
  }
  const draw = () => {
    body.replaceChildren();
    if (chunk.heading) body.append(el('h4', {}, highlighted(chunk.heading, matched)));
    if (from > 0) body.append(el('div', { class: 'gap' }, '…'));
    for (let i = from; i < to; i++) {
      const kind = [lines[i].startsWith('• ') && 'bullet', lines[i].startsWith('Notes: ') && 'notes', best && i >= best[0] && i < best[1] && 'best'];
      body.append(el('p', { class: kind.filter(Boolean).join(' ') }, highlighted(lines[i].replace(/^Notes: /, 'Speaker notes: '), matched)));
    }
    if (to < lines.length) body.append(el('div', { class: 'gap' }, '…'));
    if (to - from < lines.length) {
      body.append(el('button', { class: 'link', type: 'button', onclick: () => { from = 0; to = lines.length; draw(); } }, 'Show the full passage'));
    }
  };
  draw();
  return body;
}

const source = (hit) => el('p', { class: 'source' }, `${hit.chunk.file}, ${where(hit.chunk).toLowerCase()}`);

/** Ordinary question: the best passage and where it came from. */
export function renderAnswers({ results, corrections }) {
  const [best] = results;
  if (!best) return [el('p', { class: 'note warn' }, 'No answer found in your files.')];
  return [
    corrections.length > 0 && el('p', { class: 'small' }, `Searched for “${corrections.map((c) => c.to).join('”, “')}”.`),
    best.percent < 45 && el('p', { class: 'note warn' }, 'Weak match. Your files may not cover this.'),
    el('div', { class: 'answer' }, passage(best), source(best)),
  ].filter(Boolean);
}

/** MCQ: the option with the best evidence, and the slide behind it on request. */
export function renderMcq(mcq, { options, confidence }) {
  if (confidence === 'none') return [el('p', { class: 'note warn' }, 'No answer found in your files.')];
  const least = options.find((o) => o.least);
  const picks = least ? [least] : options.filter((o) => o.strongest);

  let hint = '';
  if (least) hint = 'NOT question: this option has the least evidence. Check the others.';
  else if (picks.length > 1) hint = 'Not sure. These options scored almost the same.';
  else if (confidence !== 'clear') hint = 'Not certain. Check the slide.';
  if (mcq.extraText) hint += ' Only the first question was used.';

  // For a NOT question, the useful slide is the one that covers the other options.
  const best = [...options].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const proof = (least ? best : picks).find((o) => o.evidence)?.evidence ?? best.find((o) => o.evidence)?.evidence;
  return [el('div', { class: 'answer' },
    ...picks.map((o) => el('p', { class: 'pick' }, el('b', {}, `${o.label}.`), ` ${o.text}`)),
    hint && el('p', { class: 'small' }, hint.trim()),
    proof && el('details', {}, el('summary', {}, `${proof.chunk.file}, ${where(proof.chunk).toLowerCase()}`), passage(proof)))];
}
