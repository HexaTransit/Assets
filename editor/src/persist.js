// Drafts kept in the browser (IndexedDB), so that closing the tab, a crash or an expired session
// does not lose the work. One draft per GitHub account and repository.

const DB = 'assets-editor';
const STORE = 'drafts';

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

/** Never throws: private windows, blocked storage or a full disk simply mean "no draft". */
export const loadDraft = (key) => run('readonly', (s) => s.get(key)).catch(() => null);
export const saveDraft = (key, value) => run('readwrite', (s) => s.put(value, key)).then(() => true).catch(() => false);
export const clearDraft = (key) => run('readwrite', (s) => s.delete(key)).catch(() => {});
