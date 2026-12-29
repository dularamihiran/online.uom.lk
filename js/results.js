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

const EXCERPT_LINES = 7;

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

function breakdownLines(o) {
  if (o.combined) return [el('p', { class: 'meta-line' }, 'Combined option evaluated from the referenced options.')];
  const b = o.breakdown;
  if (!b) return [];
  const phrases = b.matchedPhrases.length ? b.matchedPhrases.join(', ') : 'None';
  const prox = b.proximity === 'None' ? '0%' : `+${b.proximityBonus}% (${b.proximity})`;
  return [
    el('p', { class: 'meta-line' }, el('b', {}, 'Source: '), o.evidence ? `${o.evidence.chunk.file}, ${where(o.evidence.chunk).toLowerCase()}` : 'No match in top retrieved slides'),
    el('p', { class: 'meta-line' }, el('b', {}, 'Matched phrases: '), phrases),
    el('p', { class: 'meta-line' }, el('b', {}, 'Breakdown: '), `Terms ${b.termCoverage}% · Phrases +${b.phraseBonus}% · Proximity ${prox}`),
  ];
}

function compareCard(o, rankIndex, flipped) {
  const picked = flipped ? o.least : o.strongest;
  return el(
    'div',
    { class: `compare-card${picked ? ' is-pick' : ''}` },
    el(
      'div',
      { class: 'compare-head' },
      el('span', { class: 'compare-title' }, el('b', {}, `#${rankIndex + 1} ${o.label}.`), ` ${o.text}`),
      el('span', { class: 'score-pill' }, `${o.percent ?? 0}%`),
    ),
    ...breakdownLines(o),
    o.evidence
      ? passage(o.evidence)
      : el('p', { class: 'small muted-gap' }, 'No supporting snippet found in the top retrieved slides.'),
  );
}

/** MCQ: ranked options, manual flip toggle on negation, and top-2 side-by-side evidence. */
export function renderMcq(mcq, result) {
  const { options, confidence, negative } = result;
  const baseRanked = result.ranked ?? options.filter((o) => o.score !== null).sort((a, b) => b.score - a.score);

  if (confidence === 'none') {
    return [
      negative && el('p', { class: 'neg-row' }, el('span', { class: 'neg-badge' }, 'Negation detected')),
      el('p', { class: 'note warn' }, 'No answer found in your files.'),
    ].filter(Boolean);
  }

  let flipped = false;
  const card = el('div', { class: 'answer' });

  const draw = () => {
    const ranked = flipped ? [...baseRanked].sort((a, b) => a.score - b.score) : baseRanked;
    const picks = flipped ? options.filter((o) => o.least) : options.filter((o) => o.strongest);
    let hint = '';
    if (negative && flipped) hint = 'Ranking flipped: showing options with the least supporting evidence first.';
    else if (negative) hint = 'Negation detected in stem — showing strongest evidence first. Use “Flip ranking” if looking for the unsupported option.';
    else if (picks.length > 1) hint = 'Close call: these options scored almost the same.';
    else if (confidence !== 'clear') hint = 'Close or uncertain match — verify with the evidence below.';
    if (mcq.extraText) hint += ' Only the first question was used.';

    const negBar =
      negative &&
      el(
        'div',
        { class: 'neg-row' },
        el('span', { class: 'neg-badge' }, 'Negation detected'),
        el(
          'button',
          {
            type: 'button',
            class: `btn-flip${flipped ? ' is-on' : ''}`,
            'aria-pressed': String(flipped),
            onclick: () => {
              flipped = !flipped;
              draw();
            },
          },
          flipped ? 'Flip ranking: On (Least first)' : 'Flip ranking',
        ),
      );

    const rankList = el(
      'ol',
      { class: 'mcq-rank' },
      ...ranked.map((o, idx) => {
        const isPick = flipped ? o.least : o.strongest;
        return el(
          'li',
          { class: isPick ? 'is-pick' : '' },
          el('span', { class: 'rank-num' }, `#${idx + 1}`),
          el('span', { class: 'rank-text' }, el('b', {}, `${o.label}.`), ` ${o.text}`),
          el('span', { class: 'score-pill' }, `${o.percent ?? 0}%`),
        );
      }),
    );

    const topTwo = ranked.slice(0, 2);
    const compare =
      topTwo.length > 0 &&
      el(
        'div',
        { class: 'compare-wrap' },
        el('p', { class: 'compare-heading' }, `Top ${topTwo.length} closest options — evidence & breakdown`),
        el('div', { class: 'compare-grid' }, ...topTwo.map((o, idx) => compareCard(o, idx, flipped))),
      );

    card.replaceChildren(
      ...[
        negBar,
        ...picks.map((o) => el('p', { class: 'pick' }, el('b', {}, `${o.label}.`), ` ${o.text}`)),
        hint && el('p', { class: 'small' }, hint.trim()),
        rankList,
        compare,
      ].filter(Boolean),
    );
  };

  draw();
  return [card];
}
