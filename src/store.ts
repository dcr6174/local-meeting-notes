import type { Segment } from './notes';

export interface Session {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  segments: Segment[];
  source: 'sample' | 'recording' | 'file' | 'paste';
  /** Checked action items by id. */
  checked: Record<string, boolean>;
  /** The original audio, kept only on this device so timestamps can seek after a reload. */
  audio?: Blob;
  audioName?: string;
}

const DB = 'local-meeting-notes';
const STORE = 'sessions';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const listSessions = async (): Promise<Session[]> =>
  (await tx<Session[]>('readonly', (s) => s.getAll())).sort((a, b) => b.updatedAt - a.updatedAt);
export const getSession = (id: string) => tx<Session | undefined>('readonly', (s) => s.get(id));
export const saveSession = (session: Session) => tx('readwrite', (s) => s.put(session));
export const deleteSession = (id: string) => tx('readwrite', (s) => s.delete(id));

export function newId(): string {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
