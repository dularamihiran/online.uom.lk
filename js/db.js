// IndexedDB storage: files, their text chunks and settings.
const NAME = 'study-assistant';
let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, 2);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('documents', { keyPath: 'id' });
        db.createObjectStore('chunks', { keyPath: 'id' });
        db.createObjectStore('meta');
      }
      // Version 1 kept a search history, which the app no longer has.
      if (db.objectStoreNames.contains('history')) db.deleteObjectStore('history');
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Close other tabs of this app and reload.'));
  });
  return opening;
}

// Runs fn inside one transaction and resolves once everything is saved.
async function tx(stores, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    t.oncomplete = () => resolve(result instanceof IDBRequest ? result.result : result);
    t.onerror = t.onabort = () =>
      reject(t.error?.name === 'QuotaExceededError' ? new Error('This device has no storage space left for more files.') : t.error);
    result = fn(...stores.map((s) => t.objectStore(s)));
  });
}

export const allDocuments = () => tx(['documents'], 'readonly', (d) => d.getAll());
export const allChunks = () => tx(['chunks'], 'readonly', (c) => c.getAll());

/** Swaps the stored files for a new set in one step. */
export const replaceAll = (documents, chunks) =>
  tx(['documents', 'chunks'], 'readwrite', (d, c) => {
    d.clear();
    c.clear();
    for (const x of documents) d.put(x);
    for (const x of chunks) c.put(x);
  });

export const getMeta = (key) => tx(['meta'], 'readonly', (m) => m.get(key));
export const setMeta = (key, value) => tx(['meta'], 'readwrite', (m) => void m.put(value, key));
