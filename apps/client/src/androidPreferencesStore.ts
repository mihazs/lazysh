import { openObjectStore } from './indexedDbOpen';

const databaseName = 'lazysh.preferences';
const storeName = 'settings';
const recordKey = 'current';

const open = () => openObjectStore(databaseName, storeName, 'Preferences storage is blocked');

export async function readAndroidPreferences(): Promise<unknown> {
  const database = await open();
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(storeName).objectStore(storeName).get(recordKey);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

export async function writeAndroidPreferences(value: unknown): Promise<void> {
  const database = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite', {durability: 'strict'});
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Preferences write aborted'));
      transaction.objectStore(storeName).put(value, recordKey);
    });
  } finally {
    database.close();
  }
}
