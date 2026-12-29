// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMcq, specialOption } from '../js/mcq.js';
import { evaluateMath, tryEvaluateMathInput } from '../js/math.js';
import { Engine } from '../js/engine.js';
import { stem, tokenize } from '../js/text.js';
import { chunkPages, processFile } from '../js/extract.js';
import { makeKnowledgeBase, parseKnowledgeBase } from '../js/kb-format.js';
import { zipSync, strToU8 } from '../vendor/fflate.js';

const labels = (t) => parseMcq(t)?.options.map((o) => `${o.label}=${o.text}`);

test('recognises common MCQ layouts', () => {
  const want = ['A=red', 'B=green', 'C=blue', 'D=pink'];
  assert.deepEqual(labels('Which colour?\nA) red\nB) green\nC) blue\nD) pink'), want);
  assert.deepEqual(labels('Which colour?\nA. red\nB. green\nC. blue\nD. pink'), want);
  assert.deepEqual(labels('Which colour?\n(a) red\n(b) green\n(c) blue\n(d) pink'), want);
  assert.deepEqual(labels('Which colour? A) red B) green C) blue D) pink'), want);
  assert.deepEqual(labels('1. Which colour?\r\na.\r\nred\r\nb.\r\ngreen\r\nc.\r\nblue\r\nd.\r\npink'), want);
  assert.deepEqual(labels('Which colour?\n1. red\n2. green\n3. blue\n4. pink'), ['1=red', '2=green', '3=blue', '4=pink']);
  assert.deepEqual(labels('Which colour?\n1) red\n2) green'), ['1=red', '2=green']);
});

test('keeps the question number and a second question out of the way', () => {
  const m = parseMcq('5. Which colour?\nA) red\nB) green\n\n6. Which shape?\nA) round\nB) square');
  assert.equal(m.stem, 'Which colour?');
  assert.deepEqual(m.options.map((o) => o.text), ['red', 'green']);
  assert.equal(m.extraText, true);
});

test('does not mistake ordinary questions for MCQs', () => {
  assert.equal(parseMcq('What is steganography?'), null);
  assert.equal(parseMcq('What is 4:2:0 chroma subsampling?'), null);
  assert.equal(parseMcq('Explain MPEG-1. Also explain MPEG-2.'), null);
  assert.equal(parseMcq('A) red\nB) green'), null);
  assert.equal(parseMcq(''), null);
});

test('detects NOT / EXCEPT questions without misfiring on property descriptions', () => {
  const neg = (s) => parseMcq(`${s}\nA) x\nB) y`).negative;
  assert.equal(neg('Which is NOT a codec?'), true);
  assert.equal(neg('Which of these are NOT valid?'), true);
  assert.equal(neg('Which statement is NOT true?'), true);
  assert.equal(neg('Select the NOT correct statement:'), true);
  assert.equal(neg('All are codecs except:'), true);
  assert.equal(neg('Which of these is not a codec?'), true);
  assert.equal(neg('Which is LEAST likely to cause jitter?'), true);
  assert.equal(neg('Which is FALSE about DCT?'), true);
  assert.equal(neg('Which option is INCORRECT?'), true);
  assert.equal(neg('Which method does NOT actually remove data?'), false);
  assert.equal(neg('Which formats do not discard samples?'), false);
  assert.equal(neg('At least two frames are needed'), false);
  assert.equal(neg('Which is a codec?'), false);
  assert.equal(neg('Which notation is used?'), false);
});

test('recognises combined options', () => {
  const options = ['A', 'B', 'C', 'D'].map((label) => ({ label }));
  assert.equal(specialOption('All of the above', options).kind, 'all');
  assert.equal(specialOption('None of these', options).kind, 'none');
  assert.deepEqual(specialOption('Both A and C', options), { kind: 'refs', indexes: [0, 2] });
  assert.equal(specialOption('A buffer and a delay', options), null);
});

test('stems and tokenises consistently', () => {
  assert.equal(stem('compression'), stem('compressed'));
  assert.notEqual(stem('lossy'), stem('lossless'));
  const terms = (s) => tokenize(s).flatMap((t) => t.terms);
  assert.deepEqual(terms('MPEG-2'), terms('mpeg 2'));
  assert.deepEqual(terms('quantisation colour'), terms('quantization color'));
  assert.deepEqual(terms('I-frame'), terms('I frames'));
});

const chunk = (id, page, heading, text, file = 'a.pdf') => ({ id, docId: 'd', file, page, pageEnd: page, heading, text });
const engine = new Engine([
  chunk('1', 1, 'Frame types', 'I-frame: coded without reference to other frames.\nP-frame: predicted from the previous frame.\nB-frame: predicted from both directions.'),
  chunk('2', 2, 'Steganography', 'Steganography is hiding the existence of a message.'),
  chunk('3', 3, 'Encryption', 'Encryption makes a message unreadable without a key.'),
  chunk('4', 4, 'Latency', 'Interrupt Latency\nTime from an interrupt arriving to it being serviced\nDispatch Latency\nTime needed to stop one process and start another'),
]);

test('finds the right page, also with typos and partial words', () => {
  const page = (q) => engine.search(q).results[0]?.chunk.page;
  assert.equal(page('What is steganography?'), 2);
  assert.equal(page('what is steganograhpy'), 2);
  assert.equal(page('ENCRYPT'), 3);
  assert.equal(engine.search('steganograhpy').corrections[0].to, 'steganography');
  assert.deepEqual(engine.search('volcano').results, []);
  assert.deepEqual(engine.search('volcano').missing, ['volcano']);
});

test('scores MCQ options by evidence', () => {
  const best = (t) => engine.scoreMcq(parseMcq(t)).options.filter((o) => o.strongest).map((o) => o.label);
  assert.deepEqual(best('Which frame is coded without reference to other frames?\nA) P-frame\nB) I-frame\nC) B-frame'), ['B']);
  assert.deepEqual(best('Time needed to stop one process and start another is:\nA) Interrupt latency\nB) Dispatch latency'), ['B']);
  const none = engine.scoreMcq(parseMcq('Which volcano?\nA) Etna\nB) Fuji'));
  assert.equal(none.confidence, 'none');
  assert.ok(none.options.every((o) => !o.strongest));
  const neg = engine.scoreMcq(parseMcq('Which is NOT a way to hide or protect a message?\nA) Steganography\nB) Encryption\nC) Cooking'));
  assert.equal(neg.options.find((o) => o.least).label, 'C');
});

test('an empty knowledge base does not crash', () => {
  const e = new Engine([]);
  assert.deepEqual(e.search('anything').results, []);
  assert.equal(e.scoreMcq(parseMcq('What?\nA) x1\nB) y1')).confidence, 'none');
});

test('splits long pages with overlap and keeps page numbers', () => {
  const lines = Array.from({ length: 60 }, (_, i) => `line ${i} has exactly nine words in it now`);
  const chunks = chunkPages([{ page: 7, heading: 'Long', lines }]);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) {
    assert.equal(c.page, 7);
    assert.equal(c.pageEnd, 7);
    assert.ok(c.text.split(/\s+/).length <= 150);
  }
  const last = chunks[0].text.split('\n').at(-1);
  assert.ok(chunks[1].text.includes(last), 'neighbouring chunks overlap');
});

test('keeps page boundaries intact across short and normal pages', () => {
  const chunks = chunkPages([
    { page: 1, heading: 'Module Overview', lines: [] },
    { page: 2, heading: 'Video Compression', lines: ['DCT transforms blocks into frequency coefficients.'] },
  ]);
  assert.deepEqual(chunks.map((c) => [c.page, c.pageEnd]), [[1, 1], [2, 2]]);
});

test('scores options only against top stem chunks and flags least-supported option without auto-flipping', () => {
  const docs = [
    chunk('s1', 1, 'Chroma Subsampling', 'Chroma subsampling reduces colour bandwidth using 4:2:0 sampling ratio while keeping luminance full resolution.'),
    // Many unrelated chunks repeating "lossless compression" should not hijack a chroma subsampling question
    ...Array.from({ length: 10 }, (_, k) =>
      chunk(`x${k}`, 10 + k, `Audio codec ${k}`, 'Audio archive format uses lossless compression with Huffman coding.')
    ),
  ];
  const e = new Engine(docs);
  const res = e.scoreMcq(parseMcq('Chroma subsampling reduces colour bandwidth using which sampling ratio?\nA) lossless compression\nB) 4:2:0 sampling ratio\nC) Huffman coding'));
  assert.equal(res.ranked[0].label, 'B');
  assert.equal(res.ranked[0].strongest, true);
  assert.ok(res.ranked[0].breakdown.matchedPhrases.length >= 1);
  assert.equal(res.ranked[0].breakdown.proximity, 'Same sentence');
  assert.ok(res.stemChunks.length <= 8);

  const neg = e.scoreMcq(parseMcq('Which is LEAST likely related to chroma subsampling?\nA) colour bandwidth\nB) 4:2:0 sampling\nC) lossless compression'));
  assert.equal(neg.negative, true);
  // Default ranking stays strongest-first until the user clicks "Flip ranking"
  assert.ok(['A', 'B'].includes(neg.ranked[0].label));
  assert.equal(neg.ranked.at(-1).label, 'C');
  assert.equal(neg.ranked.at(-1).least, true);
});

test('reads PPTX slides in presentation order, with notes and entities', async () => {
  const slide = (title, body) =>
    `<p:sld><p:sp><p:nvPr><p:ph type="title"/></p:nvPr><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:sp><p:sp><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:sp></p:sld>`;
  const zip = zipSync({
    'ppt/presentation.xml': strToU8('<p:sldIdLst><p:sldId id="1" r:id="r2"/><p:sldId id="2" r:id="r1"/></p:sldIdLst>'),
    'ppt/_rels/presentation.xml.rels': strToU8('<Relationship Id="r1" Type="x/slide" Target="slides/slide1.xml"/><Relationship Id="r2" Type="x/slide" Target="slides/slide2.xml"/>'),
    'ppt/slides/slide1.xml': strToU8(slide('Second', 'shown last in the deck even though the file is slide1')),
    'ppt/slides/slide2.xml': strToU8(slide('First', 'R &amp; D uses &lt;b&gt; tags in this example text')),
    'ppt/slides/_rels/slide2.xml.rels': strToU8('<Relationship Id="n" Type="x/notesSlide" Target="../notesSlides/n1.xml"/>'),
    'ppt/notesSlides/n1.xml': strToU8('<p:sp><p:ph type="body"/><a:p><a:r><a:t>Remember to explain this part</a:t></a:r></a:p></p:sp>'),
  });
  const { document, chunks } = await processFile('deck.pptx', zip);
  assert.equal(document.pageCount, 2);
  assert.deepEqual(chunks.map((c) => [c.page, c.heading]), [[1, 'First'], [2, 'Second']]);
  assert.match(chunks[0].text, /R & D uses <b> tags/);
  assert.match(chunks[0].text, /Notes: Remember to explain/);
});

test('rejects broken files with a readable message', async () => {
  const junk = new TextEncoder().encode('not a real file');
  await assert.rejects(processFile('x.pdf', junk.slice()), /not a valid PDF/);
  await assert.rejects(processFile('x.pptx', junk.slice()), /not a valid \.pptx/);
  await assert.rejects(processFile('x.docx', junk.slice()), /Only \.pdf and \.pptx/);
});

test('evaluates math expressions safely and distinguishes them from theory/MCQ inputs', () => {
  assert.equal(evaluateMath('(4/20) + (6/30) + (8/50)'), 0.56);
  assert.ok(Math.abs(evaluateMath('5 * (2^(1/5) - 1)') - 0.743491774985) < 1e-9);
  assert.equal(evaluateMath('2^3^2'), 512);
  assert.equal(evaluateMath('-2^2'), -4);
  assert.equal(evaluateMath('(-2)^2'), 4);
  assert.equal(evaluateMath('sqrt(16) + pow(2, 3) + abs(-5)'), 17);
  assert.equal(evaluateMath('log(100) + ln(e)'), 3);
  assert.ok(Math.abs(evaluateMath('sin(pi/2) + cos(0) + tan(0)') - 2) < 1e-12);

  assert.equal(tryEvaluateMathInput('calculate (4/20) + (6/30)').formatted, '0.4');
  assert.equal(tryEvaluateMathInput('compute: sqrt(81) / 3').formatted, '3');
  assert.equal(tryEvaluateMathInput('Solve 2^10').formatted, '1024');
  assert.equal(tryEvaluateMathInput('evaluate ln(e^3)?').formatted, '3');

  // Errors are caught cleanly instead of throwing
  assert.equal(tryEvaluateMathInput('(2 + 3').ok, false);
  assert.match(tryEvaluateMathInput('1 / 0').error, /zero/i);
  assert.match(tryEvaluateMathInput('sqrt(-4)').error, /negative/i);
  assert.match(tryEvaluateMathInput('log(0)').error, /positive/i);

  // Theory & MCQ inputs must NOT be misclassified as math
  assert.equal(tryEvaluateMathInput('42'), null);
  assert.equal(tryEvaluateMathInput('What is 4:2:0 chroma subsampling?'), null);
  assert.equal(tryEvaluateMathInput('Calculate the F1 score from precision and recall'), null);
  assert.equal(tryEvaluateMathInput('Which metric is best?\nA) Precision\nB) Recall'), null);
});

test('knowledge base files survive a round trip and bad ones are refused', () => {
  const doc = { id: 'd', name: 'a.pdf', type: 'pdf', pageCount: 4, emptyPages: 0, chunkCount: 1, addedAt: 'x' };
  const kb = parseKnowledgeBase(JSON.parse(JSON.stringify(makeKnowledgeBase([doc], [chunk('1', 1, 'H', 'T')]))));
  assert.deepEqual(kb.documents, [doc]);
  assert.equal(kb.chunks.length, 1);
  assert.throws(() => parseKnowledgeBase({ hello: 1 }), /not a knowledge base/);
  assert.throws(() => parseKnowledgeBase(null), /not a knowledge base/);
});
