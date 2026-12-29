// The knowledge_base.json format, shared by the app and the build script.
const FORMAT = 'study-assistant-kb';

export function makeKnowledgeBase(documents, chunks) {
  return { format: FORMAT, version: 1, createdAt: new Date().toISOString(), documents, chunks };
}

/** Checks an imported file and returns only the fields the app uses. */
export function parseKnowledgeBase(data) {
  if (!data || data.format !== FORMAT || !Array.isArray(data.documents) || !Array.isArray(data.chunks)) {
    throw new Error('This is not a knowledge base file exported from this app.');
  }
  if (data.version !== 1) throw new Error('This knowledge base was made by a newer version of the app.');
  const text = (v) => (typeof v === 'string' ? v : '');
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const chunks = data.chunks
    .filter((c) => c && c.id && c.docId && (c.text || c.heading))
    .map((c) => ({
      id: String(c.id), docId: String(c.docId), file: text(c.file),
      page: num(c.page), pageEnd: num(c.pageEnd) || num(c.page), heading: text(c.heading), text: text(c.text),
    }));
  const counts = new Map();
  for (const c of chunks) counts.set(c.docId, (counts.get(c.docId) || 0) + 1);
  const documents = data.documents
    .filter((d) => d && d.id && d.name)
    .map((d) => ({
      id: String(d.id), name: String(d.name), type: d.type === 'pptx' ? 'pptx' : 'pdf',
      pageCount: num(d.pageCount), emptyPages: num(d.emptyPages),
      chunkCount: counts.get(String(d.id)) || 0, addedAt: text(d.addedAt),
    }));
  const known = new Set(documents.map((d) => d.id));
  return { createdAt: text(data.createdAt), documents, chunks: chunks.filter((c) => known.has(c.docId)) };
}
