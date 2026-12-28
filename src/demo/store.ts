// Keeps the visitor's copy of the demo in the browser's IndexedDB. If the browser refuses (some private
// windows do), the demo still works, but only until the page is closed.

export type Meta = { version: string; built: number; schema: number };

const idb = () => new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open('granary-demo', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('copy');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function read<T>(key: string): Promise<T | null> {
  try {
    const db = await idb();
    try {
      return await new Promise<T | null>((resolve, reject) => {
        const req = db.transaction('copy').objectStore('copy').get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export const readMeta = () => read<Meta>('meta');
export const readData = () => read<Uint8Array>('data');

export async function write(meta: Meta, data: Uint8Array) {
  try {
    const db = await idb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('copy', 'readwrite');
        tx.objectStore('copy').put(meta, 'meta');
        tx.objectStore('copy').put(data, 'data');
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch { /* kept in memory only */ }
}
