// Local search and MCQ scoring. No network, no AI model: BM25 ranking from
// MiniSearch plus stem-first retrieval, phrase matching, and proximity scoring.
import MiniSearch from '../vendor/minisearch.js';
import { allTerms, queryTerms, tokenize } from './text.js';
import { specialOption } from './mcq.js';

const TOP_STEM_CHUNKS = 8;

export class Engine {
  constructor(chunks) {
    this.chunks = new Map(chunks.map((c) => [c.id, c]));
    this.df = new Map();
    this.surface = new Map(); // stem -> a readable form, for "did you mean"
    this.unitCache = new Map();
    this.index = new MiniSearch({
      fields: ['heading', 'text'],
      tokenize: allTerms,
      processTerm: (t) => t,
      searchOptions: { processTerm: (t) => t },
    });
    this.index.addAll(chunks);
    for (const c of chunks) {
      const seen = new Set();
      for (const { raw, terms } of tokenize(`${c.heading}\n${c.text}`)) {
        for (const t of terms) {
          if (!seen.has(t)) this.df.set(t, (this.df.get(t) || 0) + 1);
          seen.add(t);
          if (!this.surface.has(t)) this.surface.set(t, raw.toLowerCase());
        }
      }
    }
  }

  /** Swaps misspelt words for the closest word that is in the files. */
  #correct(terms, maxEdits = 2) {
    const fixed = new Map();
    const corrections = [];
    for (const [t, w] of terms) {
      const better = this.df.has(t) || t.length < 6 || !/^[a-z]+$/.test(t) ? null : this.#closest(t, maxEdits);
      if (better) corrections.push([t, better]);
      fixed.set(better ?? t, Math.max(w, fixed.get(better ?? t) || 0));
    }
    return { terms: fixed, corrections };
  }

  #closest(term, maxEdits) {
    const allowed = Math.min(maxEdits, term.length >= 8 ? 2 : 1);
    let best = null;
    for (const [t, n] of this.df) {
      if (t[0] !== term[0] || Math.abs(t.length - term.length) > allowed || !/^[a-z]+$/.test(t)) continue;
      const d = editDistance(term, t);
      if (d <= allowed && (!best || d < best.d || (d === best.d && n > best.n))) best = { t, d, n };
    }
    return best?.t ?? null;
  }

  // Rare words say more about the topic than common ones; high-DF corpus words get extra damping.
  idf(term) {
    const n = this.df.get(term) || 0;
    const base = Math.log(1 + (this.chunks.size - n + 0.5) / (n + 0.5));
    if (this.chunks.size >= 10 && n / this.chunks.size > 0.3) return base * 0.5;
    return base;
  }

  weigh(terms) {
    return new Map([...terms].map(([t, w]) => [t, w * this.idf(t)]));
  }

  #retrieve(terms, limit) {
    if (!terms.size || !this.chunks.size) return [];
    return this.index
      .search('q', {
        tokenize: () => [...terms.keys()],
        boost: { heading: 1.6 },
        boostTerm: (t) => terms.get(t) ?? 1,
        prefix: (t) => t.length >= 4 && !/^\d/.test(t),
        weights: { fuzzy: 0, prefix: 0.3 },
      })
      .slice(0, limit)
      .map((r) => ({ chunk: this.chunks.get(r.id), bm25: r.score, matched: new Set(r.terms) }));
  }

  // A chunk's heading and lines as term sets.
  units(chunk) {
    let u = this.unitCache.get(chunk.id);
    if (!u) {
      const lines = chunk.text.split('\n').filter((l) => l.trim());
      u = { lines, sets: lines.map((l) => new Set(allTerms(l))), heading: new Set(allTerms(chunk.heading)) };
      // Short lines followed by a longer one act as titles for what comes next.
      const isLabel = u.sets.map((set, i) => {
        const words = lines[i].split(/\s+/).length - (lines[i].startsWith('• ') ? 1 : 0);
        const short = words <= (lines[i].startsWith('• ') ? 4 : 6) || /:$/.test(lines[i]);
        return set.size > 0 && short && !/[.;,]$/.test(lines[i]) && (u.sets[i + 1]?.size ?? 0) >= set.size;
      });
      // labels[i]: the title lines that apply to line i, nearest first.
      u.labels = lines.map((_, i) => {
        const above = [];
        for (let up = i - 1; up >= Math.max(0, i - 4); up--) {
          if (isLabel[up]) above.push(up);
          else if (above.length) break;
        }
        return above;
      });
      u.isLabel = isLabel;
      u.all = new Set([...u.heading, ...u.sets.flatMap((s) => [...s])]);
      u.lineSeqs = lines.map((l) => phraseSeq(l));
      u.fullSeq = phraseSeq(`${chunk.heading}\n${chunk.text}`);
      this.unitCache.set(chunk.id, u);
    }
    return u;
  }

  // Where every term sits in a chunk, tracking line, layout gap, word index, and sentence index.
  #layout(chunk) {
    const u = this.units(chunk);
    if (!u.layout) {
      u.layout = new Map();
      let pos = 0;
      let wordPos = 0;
      let sent = 0;
      [chunk.heading, ...u.lines].forEach((text, i) => {
        let end = 0;
        for (const tok of tokenize(text)) {
          if (/[.;|!?]\s/.test(text.slice(end, tok.start))) {
            pos += 3;
            sent += 1;
          }
          pos += tok.terms.length ? 1 : 0.4;
          wordPos += 1;
          for (const t of tok.terms) {
            if (!u.layout.has(t)) u.layout.set(t, []);
            u.layout.get(t).push({ line: i - 1, pos, wordPos, sent }); // line -1 is the heading
          }
          end = tok.end;
        }
        pos += 3;
        sent += 1;
      });
    }
    return u.layout;
  }

  /** Free-text question → best passages. */
  search(question, limit = 5) {
    const { terms, corrections } = this.#correct(queryTerms(question));
    const weights = this.weigh(terms);
    const hits = this.#retrieve(terms, 40);
    const wantsDefinition = /^\s*(what\s+(is|are|does|do)|what['’]s|define|definition|explain|describe|meaning)\b/i.test(question);
    const topic = [...terms].filter(([, w]) => w === 1).map(([t]) => t);
    const top = hits[0]?.bm25 || 1;
    const phrases = extractNgrams(question);

    const results = hits.map((h) => {
      const u = this.units(h.chunk);
      const match = near(h.matched, terms);
      const whole = coverage(weights, [u.all], match);
      const win = bestWindow(u, (sets) => coverage(weights, sets, match));
      const phraseHits = matchPhrases(u.fullSeq, phrases);
      let score = 0.42 * (h.bm25 / top) + 0.33 * whole + 0.18 * win.score + Math.min(0.18, phraseHits.length * 0.08);
      if (wantsDefinition && topic.length) {
        if (topic.every((t) => u.heading.has(t))) score += 0.12;
        if (u.lines.some((l, i) => definesTopic(l, topic) && topic.every((t) => u.sets[i].has(t)))) score += 0.2;
      }
      return { chunk: h.chunk, score, percent: percent(0.6 * whole + 0.4 * win.score), lines: u.lines, best: win.range, matched: h.matched };
    });
    results.sort((a, b) => b.score - a.score);
    return {
      results: dedupe(results).slice(0, limit),
      missing: tokenize(question)
        .filter((t) => t.terms.length && t.terms.every((x) => terms.get(x) === 1 && !this.df.has(x)))
        .map((t) => t.raw),
      corrections: corrections.map(([from, to]) => ({
        from: tokenize(question).find((t) => t.terms.includes(from))?.raw ?? from,
        to: this.surface.get(to) ?? to,
      })),
    };
  }

  /** Step 1: Retrieve top 5-8 chunks using the question stem (BM25/TF-IDF + exact phrases). */
  #retrieveStemChunks(stemText, stemTerms, stemWeights, fallbackOptionTerms, limit = TOP_STEM_CHUNKS) {
    let hits = this.#retrieve(stemTerms, 30);
    if (!hits.length && fallbackOptionTerms.length) {
      const merged = new Map();
      for (const optTerms of fallbackOptionTerms) {
        for (const [t, w] of optTerms) merged.set(t, Math.max(w, merged.get(t) || 0));
      }
      hits = this.#retrieve(merged, limit);
      return hits.map((h, idx) => ({ ...h, stemScore: 0.3, stemNorm: 1 - idx * 0.08, rank: idx + 1 }));
    }
    if (!hits.length) return [];

    const stemPhrases = extractNgrams(stemText);
    const topBm25 = hits[0].bm25 || 1;
    const scored = hits.map((h) => {
      const u = this.units(h.chunk);
      const match = near(h.matched, stemTerms);
      const whole = coverage(stemWeights, [u.all], match);
      const win = bestWindow(u, (sets) => coverage(stemWeights, sets, match));
      const matchedPhrases = matchPhrases(u.fullSeq, stemPhrases);
      const phraseBoost = Math.min(0.25, matchedPhrases.reduce((s, p) => s + (p.len >= 3 ? 0.14 : 0.08), 0));
      const stemScore = 0.45 * (h.bm25 / topBm25) + 0.35 * whole + 0.2 * win.score + phraseBoost;
      return { ...h, stemScore };
    });
    scored.sort((a, b) => b.stemScore - a.stemScore);
    const top = scored.slice(0, limit);
    const maxStem = top[0]?.stemScore || 1;
    return top.map((h, idx) => ({ ...h, stemNorm: h.stemScore / maxStem, rank: idx + 1 }));
  }

  /** Scores each option strictly against the top question-stem chunks. */
  scoreMcq(mcq) {
    const stemTerms = this.#correct(queryTerms(mcq.stem)).terms;
    const stemWeights = this.weigh(stemTerms);
    const optionTerms = mcq.options.map((o) => {
      const { terms } = this.#correct(queryTerms(o.text), 1);
      return new Map([...terms].map(([k, w]) => [k, Math.max(w, 0.5)]));
    });
    const special = mcq.options.map((o) => specialOption(o.text, mcq.options));

    // Down-weight words shared across options, already in the stem, or common across the corpus.
    const optionWeights = optionTerms.map((terms) => {
      const w = new Map();
      for (const [t, base] of terms) {
        const sharing = optionTerms.filter((o, i) => !special[i] && o.has(t)).length;
        const stemFactor = stemTerms.has(t) ? 0.2 : 1;
        const shareFactor = sharing > 1 ? 1 / (sharing * 1.6) : 1;
        w.set(t, base * this.idf(t) * shareFactor * stemFactor);
      }
      return w;
    });

    // An option that only repeats words from the question stem gets penalized.
    const fresh = optionTerms.map((terms) => {
      const list = [...terms.keys()];
      return 0.55 + 0.45 * (list.filter((t) => !stemTerms.has(t)).length / (list.length || 1));
    });

    // Precompute option bigrams/trigrams, skipping phrases copied verbatim from the stem.
    const stemSeq = phraseSeq(mcq.stem);
    const optionPhrases = mcq.options.map((o, i) => {
      if (special[i]) return [];
      return extractNgrams(o.text).filter((p) => !stemSeq.includes(` ${p.key} `));
    });

    // Step 1: Retrieve top 5-8 chunks using ONLY the question stem.
    const plainTermMaps = optionTerms.filter((_, i) => !special[i]);
    const stemHits = this.#retrieveStemChunks(mcq.stem, stemTerms, stemWeights, plainTermMaps, TOP_STEM_CHUNKS);

    // Step 2: Score each option ONLY against those top retrieved chunks.
    const found = mcq.options.map(() => []);
    for (const hit of stemHits) {
      const u = this.units(hit.chunk);
      const layout = this.#layout(hit.chunk);
      const stemMatched = new Set([...stemTerms.keys()].filter((t) => u.all.has(t) || [...u.all].some((k) => t.length >= 4 && k.startsWith(t))));
      const allStemSpots = spots(layout, stemWeights, near(stemMatched, stemTerms));

      const optMatchedList = optionTerms.map((terms) =>
        new Set([...terms.keys()].filter((t) => u.all.has(t) || [...u.all].some((k) => t.length >= 4 && k.startsWith(t))))
      );
      const mentions = optionWeights.map((w, i) => {
        if (special[i]) return [];
        const distinctive = new Set([...optionTerms[i].keys()].filter((t) => !stemTerms.has(t) && optionTerms.filter((o, j) => !special[j] && o.has(t)).length === 1));
        return findMentions(layout, w, near(optMatchedList[i], optionTerms[i]), distinctive);
      });
      const owners = lineOwners(mentions, u);

      mentions.forEach((list, i) => {
        // Measure proximity against stem keywords that are NOT simply repeated inside this option.
        const distinctStemSpots = allStemSpots.filter((s) => !optionTerms[i].has(s.term));
        const stemSpots = distinctStemSpots.length ? distinctStemSpots : allStemSpots;
        const chunkPhrases = matchPhrases(u.fullSeq, optionPhrases[i]);
        let best = null;
        for (const m of list) {
          const context = contextScore(m, i, stemSpots, owners, mentions);
          // Phrase matches near the mention carry extra weight; chunk-wide phrases also contribute.
          const localLineSeq = m.line >= 0 ? u.lineSeqs[m.line] : u.fullSeq;
          const localPhrases = chunkPhrases.filter((p) => localLineSeq.includes(` ${p.key} `));
          const phraseScore = scorePhrases(chunkPhrases, localPhrases);
          const proxBonus = Math.max(0.22 * context.sameSentShare, 0.14 * context.near20Share);

          const base = m.cover * (0.2 + 0.8 * context.score) * fresh[i];
          const stemRankFactor = 0.85 + 0.15 * hit.stemNorm;
          const title = owners.direct.get(-1);
          const listHeading = /,|\/|\bvs\.?\b|\band\b/i.test(hit.chunk.heading);
          const titlePenalty = !listHeading && title?.size === 1 && !title.has(i) && !u.isLabel[m.line] ? 0.72 : 1;
          const score = Math.min(1, base * stemRankFactor * titlePenalty + phraseScore + proxBonus);

          if (score > (best?.score ?? 0.02)) {
            const matchedCombined = new Set([...hit.matched, ...optMatchedList[i]]);
            best = {
              score,
              range: context.range,
              matched: matchedCombined,
              breakdown: {
                termCoverage: percent(m.cover),
                matchedTerms: m.matchedTerms.map((t) => this.surface.get(t) ?? t),
                matchedPhrases: (localPhrases.length ? localPhrases : chunkPhrases).map((p) => p.raw),
                phraseBonus: percent(phraseScore),
                proximity: context.sameSentShare > 0 ? 'Same sentence' : context.near20Share > 0 ? 'Within 20 words' : context.score >= 0.4 ? 'Same slide' : 'None',
                proximityBonus: percent(proxBonus),
                stemChunkRank: hit.rank,
              },
            };
          }
        }
        if (best) found[i].push({ ...best, chunk: hit.chunk, lines: u.lines });
      });
    }

    const options = mcq.options.map((o, i) => {
      if (special[i] || !optionTerms[i].size) {
        return { ...o, score: null, evidence: null, breakdown: null };
      }
      const [e, next] = found[i].sort((a, b) => b.score - a.score);
      const score = Math.min(1, (e?.score || 0) + 0.06 * (next?.score || 0));
      return {
        ...o,
        score,
        evidence: e ? { chunk: e.chunk, lines: e.lines, best: e.range, matched: e.matched } : null,
        breakdown: e?.breakdown ?? {
          termCoverage: 0,
          matchedTerms: [],
          matchedPhrases: [],
          phraseBonus: 0,
          proximity: 'None',
          proximityBonus: 0,
          stemChunkRank: null,
        },
      };
    });

    const plain = options.map((o) => o.score).filter((s) => s !== null);
    options.forEach((o, i) => {
      const s = special[i];
      if (!s) return;
      const picked = s.kind === 'all' ? plain : s.kind === 'refs' ? s.indexes.map((x) => options[x].score ?? 0) : null;
      if (!picked?.length) return;
      // A combined option is only as good as its weakest part.
      const low = Math.min(...picked);
      const high = Math.max(...plain);
      o.score = low >= 0.35 && low >= high * 0.7 ? Math.min(1, high * 1.02) : low * 0.6;
      o.combined = true;
    });

    const byEvidenceDesc = options.filter((o) => o.score !== null).sort((a, b) => b.score - a.score);
    const [first, second] = byEvidenceDesc;
    const s1 = first?.score || 0;
    const margin = s1 ? (s1 - (second?.score || 0)) / s1 : 0;
    let confidence = 'none';
    if (s1 >= 0.12) confidence = s1 < 0.3 ? 'weak' : margin >= 0.25 ? 'clear' : margin >= 0.08 ? 'moderate' : 'close';

    for (const o of options) {
      o.percent = o.score === null ? null : percent(o.score);
      o.strongest = !mcq.negative && confidence !== 'none' && o.score !== null && o.score >= s1 * 0.93;
      o.least = false;
    }

    let ranked = byEvidenceDesc;
    if (mcq.negative && byEvidenceDesc.length >= 2 && confidence !== 'none') {
      // Flip ranking for negation questions: least supporting evidence ranks first.
      const asc = [...byEvidenceDesc].sort((a, b) => a.score - b.score);
      const minScore = asc[0].score;
      for (const o of asc) {
        if (o.score <= minScore + 0.02) o.least = true;
      }
      ranked = asc;
    }

    return {
      options,
      ranked,
      confidence,
      negative: mcq.negative,
      stemChunks: stemHits.map((h) => ({ file: h.chunk.file, page: h.chunk.page, pageEnd: h.chunk.pageEnd, rank: h.rank })),
    };
  }
}

const percent = (x) => Math.round(Math.max(0, Math.min(1, x)) * 100);

// Longer words in a passage that start with a question term ("sub" -> "subsampling").
function near(matched, terms) {
  const map = new Map();
  for (const q of terms.keys()) {
    if (matched.has(q)) continue;
    const similar = [...matched].filter((t) => q.length >= 4 && t.startsWith(q));
    if (similar.length) map.set(q, similar);
  }
  return map;
}

function coverage(weights, sets, similar) {
  let got = 0;
  let total = 0;
  for (const [t, w] of weights) {
    total += w;
    if (sets.some((s) => s.has(t))) got += w;
    else if (similar.get(t)?.some((x) => sets.some((s) => s.has(x)))) got += w * 0.6;
  }
  return total ? got / total : 0;
}

/** The run of up to three neighbouring lines that scores best. */
function bestWindow(u, scoreOf) {
  let best = { score: 0, range: null };
  for (let n = 1; n <= 3; n++) {
    for (let i = 0; i + n <= u.sets.length; i++) {
      const score = scoreOf([...u.sets.slice(i, i + n), u.heading]);
      if (score > best.score + 1e-9) best = { score, range: [i, i + n] };
    }
  }
  return best;
}

/* ---------- Phrases (bigrams / trigrams) ---------- */

function tokenUnits(text) {
  return tokenize(text).map((tok) => ({
    key: tok.terms[0] ?? tok.raw.toLowerCase(),
    raw: tok.raw,
    content: tok.terms.length > 0,
  }));
}

const phraseSeq = (text) => ` ${tokenUnits(text).map((u) => u.key).join(' ')} `;

function extractNgrams(text) {
  const units = tokenUnits(text);
  const seen = new Set();
  const out = [];
  const push = (slice) => {
    const key = slice.map((u) => u.key).join(' ');
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, raw: slice.map((u) => u.raw).join(' '), len: slice.length });
  };
  for (let n = Math.min(4, units.length); n >= 2; n--) {
    for (let i = 0; i + n <= units.length; i++) {
      const slice = units.slice(i, i + n);
      const contentCount = slice.filter((u) => u.content).length;
      if (n === 2 && contentCount < 2) continue;
      if (n >= 3 && contentCount < 2) continue;
      push(slice);
    }
  }
  return out;
}

function matchPhrases(seq, phrases) {
  const hits = [];
  for (const p of phrases) {
    if (seq.includes(` ${p.key} `)) hits.push(p);
  }
  // Drop shorter bigrams already covered inside a matched trigram/4-gram.
  return hits.filter((p) => !hits.some((other) => other.len > p.len && ` ${other.key} `.includes(` ${p.key} `)));
}

function scorePhrases(chunkPhrases, localPhrases) {
  if (!chunkPhrases.length) return 0;
  const localSet = new Set(localPhrases.map((p) => p.key));
  let total = 0;
  for (const p of chunkPhrases) {
    const base = p.len >= 3 ? 0.2 : 0.12;
    total += localSet.has(p.key) ? base : base * 0.65;
  }
  return Math.min(0.32, total);
}

/* ---------- MCQ evidence ---------- */

function spots(layout, weights, similar) {
  const list = [];
  for (const [term, weight] of weights) {
    const at = layout.get(term);
    if (at) list.push({ term, weight, value: 1, at });
    else {
      const alike = (similar.get(term) || []).flatMap((t) => layout.get(t) || []);
      list.push({ term, weight, value: alike.length ? 0.6 : 0, at: alike });
    }
  }
  return list;
}

/** Places where an option is mentioned: the best one per line. */
function findMentions(layout, weights, similar, distinctive) {
  const terms = spots(layout, weights, similar);
  const total = terms.reduce((n, t) => n + t.weight, 0);
  const perLine = new Map();
  const heaviest = Math.max(0, ...terms.map((t) => t.weight * t.value));
  if (!heaviest) return [];
  for (const anchor of terms.filter((t) => t.weight * t.value >= heaviest * 0.4).flatMap((t) => t.at)) {
    let got = 0;
    let lo = anchor.pos;
    let hi = anchor.pos;
    let loWord = anchor.wordPos;
    let hiWord = anchor.wordPos;
    const sents = new Set([anchor.sent]);
    const matchedTerms = [];
    for (const t of terms) {
      let d = Infinity;
      let nearest = null;
      for (const o of t.at) {
        const gap = Math.abs(o.pos - anchor.pos) + (o.line === anchor.line ? 0 : 8);
        if (gap < d && Math.abs(o.line - anchor.line) <= 1) [d, nearest] = [gap, o];
      }
      if (d > 20) continue;
      got += t.weight * t.value * (nearest.line === anchor.line ? 1 - d / 60 : 0.4);
      matchedTerms.push(t.term);
      if (nearest.line === anchor.line) {
        lo = Math.min(lo, nearest.pos);
        hi = Math.max(hi, nearest.pos);
        loWord = Math.min(loWord, nearest.wordPos);
        hiWord = Math.max(hiWord, nearest.wordPos);
        sents.add(nearest.sent);
      }
    }
    // Never let a line qualify as a mention solely via stem/shared words when the option has distinctive terms.
    if (distinctive?.size && !matchedTerms.some((t) => distinctive.has(t))) continue;
    const cover = total ? got / total : 0;
    if (cover >= 0.15 && cover > (perLine.get(anchor.line)?.cover ?? 0)) {
      perLine.set(anchor.line, { line: anchor.line, lo, hi, loWord, hiWord, sents, cover, matchedTerms });
    }
  }
  return [...perLine.values()];
}

/** Which options each line talks about; a description belongs to the option named just above it. */
function lineOwners(mentions, u) {
  const direct = new Map();
  mentions.forEach((list, i) => {
    for (const m of list) {
      if (m.cover < 0.6) continue;
      if (!direct.has(m.line)) direct.set(m.line, new Set());
      direct.get(m.line).add(i);
    }
  });
  const inherited = new Map();
  for (let line = 1; line < u.lines.length; line++) {
    if (direct.has(line)) continue;
    const title = u.labels[line].find((l) => direct.has(l));
    if (title !== undefined && direct.get(title).size === 1) inherited.set(line, direct.get(title));
  }
  return { direct, inherited, labels: u.labels, isLabel: u.isLabel };
}

/** How much of the question sits close to this mention (same sentence / <= 20 words), and isn't about a rival option. */
function contextScore(m, option, stemSpots, owners, mentions) {
  const inHeading = m.line === -1;
  let got = 0;
  let total = 0;
  let sameSentGot = 0;
  let near20Got = 0;
  const lines = m.line >= 0 ? [m.line] : [];
  for (const s of stemSpots) {
    total += s.weight;
    let best = 0;
    let bestLine = -1;
    let hitSent = 0;
    let hit20 = 0;
    for (const o of s.at) {
      const between = o.pos < m.lo ? [o.pos, m.lo] : [m.hi, o.pos];
      let d = o.pos >= m.lo && o.pos <= m.hi ? 0 : between[1] - between[0];
      const wordGap = o.wordPos >= m.loWord && o.wordPos <= m.hiWord ? 0 : Math.min(Math.abs(o.wordPos - m.loWord), Math.abs(o.wordPos - m.hiWord));
      let factor = 1;
      let reach = 16;
      let rival = false;
      if (o.line === -1) {
        d = 4;
      } else if (o.line === m.line) {
        reach = 32;
        rival = mentions.some((list, i) => i !== option && list.some((x) => x.cover >= 0.6 && x.line === o.line && x.lo > between[0] && x.hi < between[1]));
        if (rival) factor = 0.6;
      } else {
        const direct = owners.direct.get(o.line);
        const above = owners.inherited.get(o.line);
        if (inHeading) d = Math.min(d, 5);
        if (direct && !direct.has(option)) factor = 0.35;
        else if (m.line >= 0 && owners.labels[m.line].includes(o.line)) factor = 1;
        else if (above) factor = above.has(option) ? 1 : 0.45;
        else if (inHeading) factor = 0.9;
        // A title further down starts a new topic, so it says little about lines above it.
        else if (o.line > m.line && owners.isLabel[o.line]) factor = 0.4;
        else factor = 0.65;
      }
      const value = (s.value * factor) / (1 + d / reach);
      if (value > best) [best, bestLine] = [value, o.line];
      if (!rival && factor >= 0.65 && s.weight > 0) {
        if (m.sents.has(o.sent)) hitSent = Math.max(hitSent, s.value);
        if (wordGap <= 20) hit20 = Math.max(hit20, s.value * factor);
      }
    }
    got += best * s.weight;
    sameSentGot += hitSent * s.weight;
    near20Got += hit20 * s.weight;
    if (best > 0.4 && bestLine >= 0) lines.push(bestLine);
  }
  // Highlight the lines that carried the evidence, if they are close together.
  const nearLines = lines.filter((l) => m.line < 0 || Math.abs(l - m.line) <= 3);
  const range = nearLines.length ? [Math.min(...nearLines), Math.max(...nearLines) + 1] : null;
  return {
    score: total ? got / total : 0,
    sameSentShare: total ? sameSentGot / total : 0,
    near20Share: total ? near20Got / total : 0,
    range,
  };
}

function definesTopic(line, topic) {
  const m = line.match(/^(?:•\s*)?(.{2,80}?)\s+(?:is|are|means?|refers?\s+to)\s|^(?:•\s*)?([^:]{2,60}):\s/i);
  if (!m) return false;
  const subject = new Set(allTerms(m[1] ?? m[2]));
  return topic.every((t) => subject.has(t)) && subject.size <= topic.length + 2;
}

// Slides that repeat word for word shouldn't fill the results.
function dedupe(results) {
  const seen = new Set();
  return results.filter((r) => {
    const key = `${r.chunk.heading}\n${r.chunk.text}`.toLowerCase().replace(/\W+/g, '');
    return !seen.has(key) && seen.add(key);
  });
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}
