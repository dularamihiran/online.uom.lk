// Text handling shared by indexing, searching and highlighting.

export const STOP_WORDS = new Set(
  `a about above after again all also am an and any are as at be because been before being below between both but by can
  could did do does doing down during each else few for from further get had has have having he her here hers him his how
  i if in into is it its itself just let like may me might more most must my no nor of off on once only or other our ours
  out over own per please same shall she should so some such than that the their theirs them then there these they this
  those through to too under until up upon us very via was we were what when where which while who whom whose why will
  with would yes yet you your yours not except within without`.split(/\s+/),
);

// Words that say how a question is phrased, not what it is about.
const QUESTION_WORDS = new Set(
  `accurate answer best call called choose consider consists correct correctly define defined definition describe
  described describes description discuss example examples explain false find following give given identify incorrect
  incorrectly known least list main mainly many mean meaning means mention much name one option options primary primarily
  purpose question refer referred refers select state statement statements term true type types typically used uses using
  usually way`.split(/\s+/),
);

// Alternatives, in order: "MPEG-2" / "H.264" / "MP3", "I-frame" / "X-ray", "4:2:0" / "57,600", plain words.
const TOKEN =
  /(?<![\p{L}\p{N}])(?:(?:mpeg|jpeg|mp|h|g|vp)[\s.\-–]?\d+(?![\p{L}\p{N}:])|[ipb][\s-]frames?(?![\p{L}\p{N}])|\p{L}-\p{L}{3,})|\d+(?:[.,:]\d+)+|[\p{L}\p{N}]+(?:['’]\p{L}+)?/giu;

/** @returns {{start:number,end:number,raw:string,terms:string[]}[]} */
export function tokenize(text) {
  const out = [];
  for (const m of text.matchAll(TOKEN)) {
    out.push({ start: m.index, end: m.index + m[0].length, raw: m[0], terms: termsOf(m[0].toLowerCase()) });
  }
  return out;
}

const cache = new Map();
function termsOf(w) {
  let t = cache.get(w);
  if (!t) {
    t = computeTerms(w);
    if (cache.size > 50000) cache.clear();
    cache.set(w, t);
  }
  return t;
}

function computeTerms(w) {
  let m;
  if ((m = w.match(/^(\p{L}+)[\s.\-–]?(\d+)$/u)) && /^(mpeg|jpeg|mp|h|g|vp)$/.test(m[1])) {
    return m[1].length > 2 ? [m[1] + m[2], m[1]] : [m[1] + m[2]];
  }
  if ((m = w.match(/^(\p{L})[\s-](\p{L}{3,})$/u))) {
    const base = stem(normaliseSpelling(m[2]));
    return [m[1] + base, base];
  }
  if (/^\d+(,\d{3})+(\.\d+)?$/.test(w)) return [w.replace(/,/g, '')];
  if (/^\d/.test(w)) return [w];
  w = w.replace(/['’]s$/, '').replace(/['’]/g, '');
  return STOP_WORDS.has(w) ? [] : [stem(normaliseSpelling(w))];
}

/** Every indexable term of a text, with repeats (the search index needs frequencies). */
export const allTerms = (text) => tokenize(text).flatMap((t) => t.terms);

/** Query terms with weights: question phrasing counts far less than the topic. */
export function queryTerms(text) {
  const weights = new Map();
  const tokens = tokenize(text);
  for (const t of tokens) {
    const w = QUESTION_WORDS.has(t.raw.toLowerCase()) ? 0.15 : 1;
    for (const term of t.terms) weights.set(term, Math.max(w, weights.get(term) || 0));
  }
  if (!weights.size) for (const t of tokens) weights.set(t.raw.toLowerCase(), 1);
  return weights;
}

// British and American spellings should find each other.
function normaliseSpelling(w) {
  if (w.length > 5) w = w.replace(/is(e|ed|es|er|ers|ing|ation|ations)$/, 'iz$1');
  if (w.length > 4) w = w.replace(/our(s|ed|ing|al)?$/, 'or$1');
  return w.replace(/^grey/, 'gray').replace(/^centre/, 'center').replace(/^analyz/, 'analys');
}

/* Porter stemmer: "compression", "compressed" and "compresses" all become "compress". */
const C = '[^aeiou][^aeiouy]*';
const V = '[aeiouy][aeiou]*';
const M0 = new RegExp(`^(${C})?${V}${C}`);
const M1 = new RegExp(`^(${C})?${V}${C}(${V})?$`);
const M2 = new RegExp(`^(${C})?${V}${C}${V}${C}`);
const HAS_VOWEL = new RegExp(`^(${C})?[aeiouy]`);
const CVC = new RegExp(`^${C}[aeiouy][^aeiouwxy]$`);
const STEP2 = {
  ational: 'ate', tional: 'tion', enci: 'ence', anci: 'ance', izer: 'ize', bli: 'ble', alli: 'al', entli: 'ent', eli: 'e',
  ousli: 'ous', ization: 'ize', ation: 'ate', ator: 'ate', alism: 'al', iveness: 'ive', fulness: 'ful', ousness: 'ous',
  aliti: 'al', iviti: 'ive', biliti: 'ble', logi: 'log',
};
const STEP3 = { icate: 'ic', ative: '', alize: 'al', iciti: 'ic', ical: 'ic', ful: '', ness: '' };
const RE2 = /^(.+?)(ational|tional|enci|anci|izer|bli|alli|entli|eli|ousli|ization|ation|ator|alism|iveness|fulness|ousness|aliti|iviti|biliti|logi)$/;
const RE3 = /^(.+?)(icate|ative|alize|iciti|ical|ful|ness)$/;
const RE4 = /^(.+?)(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/;

export function stem(w) {
  if (w.length < 4 || !/^[a-z]+$/.test(w)) return w;
  w = w.replace(/^y/, 'Y');
  if (/(ss|i)es$/.test(w)) w = w.slice(0, -2);
  else if (/[^s]s$/.test(w)) w = w.slice(0, -1);

  let m;
  if ((m = w.match(/^(.+?)eed$/))) {
    if (M0.test(m[1])) w = w.slice(0, -1);
  } else if ((m = w.match(/^(.+?)(ed|ing)$/)) && HAS_VOWEL.test(m[1])) {
    w = m[1];
    if (/(at|bl|iz)$/.test(w)) w += 'e';
    else if (/([^aeiouylsz])\1$/.test(w)) w = w.slice(0, -1);
    else if (CVC.test(w)) w += 'e';
  }
  if ((m = w.match(/^(.+?)y$/)) && HAS_VOWEL.test(m[1])) w = m[1] + 'i';
  if ((m = w.match(RE2)) && M0.test(m[1])) w = m[1] + STEP2[m[2]];
  if ((m = w.match(RE3)) && M0.test(m[1])) w = m[1] + STEP3[m[2]];
  if ((m = w.match(RE4))) {
    if (M2.test(m[1])) w = m[1];
  } else if ((m = w.match(/^(.+?[st])ion$/)) && M2.test(m[1])) w = m[1];
  if ((m = w.match(/^(.+?)e$/)) && (M2.test(m[1]) || (M1.test(m[1]) && !CVC.test(m[1])))) w = m[1];
  if (/ll$/.test(w) && M2.test(w)) w = w.slice(0, -1);
  return w.replace(/^Y/, 'y');
}
