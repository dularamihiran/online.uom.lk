// Recognises a pasted multiple-choice question and splits it into stem + options.

const STYLES = [
  { name: 'letters', label: '([A-Ha-h])', value: (s) => s.toLowerCase().charCodeAt(0) - 96 },
  { name: 'numbers', label: '(\\d{1,2})', value: Number },
  { name: 'roman', label: '(viii|vii|vi|iv|iii|ii|i|v)', value: (s) => ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii'].indexOf(s.toLowerCase()) + 1 },
];

export function parseMcq(input) {
  const text = input.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
  // Options on their own lines are the safest signal; one-line questions are tried second.
  for (const before of ['(?:^|\\n)[ \\t]*', '(?:^|\\s)']) {
    for (const style of STYLES) {
      const marks = findMarks(text, before, style);
      const run = bestRun(marks);
      if (run.length < 2) continue;
      const stem = text.slice(0, run[0].start).trim();
      if (!stem) continue;
      let extra = false;
      const options = run.map((m, i) => {
        let body = text.slice(m.end, run[i + 1]?.start ?? text.length);
        if (i === run.length - 1) {
          // Stop at a blank line so a second pasted question isn't read as part of the last option.
          const cut = body.trimStart().search(/\n\s*\n|\n\s*(?:Q(?:uestion)?\s*)?\d{1,3}\s*[.):]\s/i);
          if (cut > 0) {
            extra = /\S/.test(body.trimStart().slice(cut));
            body = body.trimStart().slice(0, cut);
          }
        }
        return { label: m.label.length === 1 && /[a-z]/.test(m.label) ? m.label.toUpperCase() : m.label, text: body.replace(/\s+/g, ' ').trim() };
      });
      if (options.some((o) => !o.text)) continue;
      const cleanStem = stem.replace(/^\s*(?:Q(?:uestion)?\s*)?\d{1,3}\s*[.):]\s*/i, '').replace(/\s+/g, ' ');
      return { stem: cleanStem, options, negative: isNegative(cleanStem), extraText: extra };
    }
  }
  return null;
}

function findMarks(text, before, style) {
  const re = new RegExp(`${before}(?:[([]\\s*${style.label}\\s*[)\\]][.:]?|${style.label}\\s*[).:\\]])(?=\\s|[^\\s\\d])`, 'gi');
  const marks = [];
  let m;
  while ((m = re.exec(text))) {
    const label = m[1] ?? m[2];
    const start = m.index + m[0].search(/\S/);
    marks.push({ label, value: style.value(label), start, end: m.index + m[0].length });
    re.lastIndex = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  return marks;
}

// The longest 1,2,3… (or A,B,C…) sequence in the text.
function bestRun(marks) {
  let best = [];
  marks.forEach((first, i) => {
    if (first.value !== 1) return;
    const run = [first];
    for (const m of marks.slice(i + 1)) {
      if (m.value === run.length + 1) run.push(m);
      else if (m.value === 1 && run.length > 1) break;
    }
    if (run.length > best.length) best = run;
  });
  return best;
}

export const isNegative = (stem) =>
  /\b(?:is|are|was|were)\s+not\b/i.test(stem) ||
  /\b(?:isn['’]t|aren['’]t|wasn['’]t|weren['’]t)\b/i.test(stem) ||
  /\bnot\s+(?:true|correct|valid|accurate|applicable)\b/i.test(stem) ||
  /\b(?:except|incorrect|false|untrue)\b/i.test(stem) ||
  /(?<!\bat\s)\bleast\s+(?:likely|related|accurate|suitable|valid|true|correct|important|common|effective|often)\b/i.test(stem);

/** "All of the above", "None of these", "Both A and C" need different treatment from ordinary options. */
export function specialOption(text, options) {
  if (/^\s*(all|both|each)\s+(of\s+)?(the\s+)?(above|these|options|answers|others)\b/i.test(text)) return { kind: 'all' };
  if (/^\s*(none|neither)\s+(of\s+)?(the\s+)?(above|these|options|answers|others)\b/i.test(text)) return { kind: 'none' };
  const refs = text.match(/^\s*(?:both\s+)?(?:options?\s+)?\(?([A-H]|\d|[ivx]+)\)?((?:\s*(?:,|and|&)\s*\(?(?:[A-H]|\d|[ivx]+)\)?)+)\s*(?:only)?\s*\.?\s*$/i);
  if (refs) {
    const wanted = `${refs[1]} ${refs[2]}`.toUpperCase().match(/\b(?:[A-H]|\d|[IVX]+)\b/g) || [];
    const indexes = wanted.map((w) => options.findIndex((o) => o.label.toUpperCase() === w));
    if (indexes.length > 1 && indexes.every((i) => i >= 0)) return { kind: 'refs', indexes };
  }
  return null;
}
