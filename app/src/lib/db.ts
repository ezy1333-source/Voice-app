import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import type { Item, OutboxEntry } from './types';

// The offline copy lives in an SQLCipher-encrypted database. Its key is made
// once on this phone and kept in Android's secure key storage. If encryption
// isn't actually active, the app refuses to store anything.

const DB_NAME = 'voiceinbox.db';
const KEY_NAME = 'dbKey';

export class EncryptionUnavailableError extends Error {
  constructor() {
    super('encryption_unavailable');
  }
}

const toHex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let cipherVersion = '';

/** SQLCipher version confirmed at startup (shown in Settings > Status). Empty until the database opens. */
export const storageCipher = () => cipherVersion;

export function getDb() {
  dbPromise ??= open();
  return dbPromise;
}

async function open() {
  let key = await SecureStore.getItemAsync(KEY_NAME);
  if (!key) {
    key = toHex(Crypto.getRandomBytes(32));
    await SecureStore.setItemAsync(KEY_NAME, key, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  }
  const db = await SQLite.openDatabaseAsync(DB_NAME);
  // Without SQLCipher in the build, PRAGMA key silently does nothing, so check first.
  const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
  if (!cipher?.cipher_version) {
    await db.closeAsync();
    throw new EncryptionUnavailableError();
  }
  await db.execAsync(`PRAGMA key = "x'${key}'";`);
  cipherVersion = cipher.cipher_version;
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL, created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
  `);
  return db;
}

export async function loadItems(): Promise<Item[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ json: string }>('SELECT json FROM items');
  return rows.map(r => JSON.parse(r.json) as Item);
}

export async function saveItems(items: Item[]) {
  if (!items.length) return;
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    for (const it of items) await db.runAsync('INSERT OR REPLACE INTO items (id, json, seq) VALUES (?, ?, ?)', it.id, JSON.stringify(it), it.seq ?? 0);
  });
}

export async function getItem(id: string): Promise<Item | null> {
  const db = await getDb();
  const r = await db.getFirstAsync<{ json: string }>('SELECT json FROM items WHERE id = ?', id);
  return r ? (JSON.parse(r.json) as Item) : null;
}

export async function addOutbox(e: OutboxEntry) {
  const db = await getDb();
  await db.runAsync('INSERT OR REPLACE INTO outbox (id, json, created) VALUES (?, ?, ?)', e.id, JSON.stringify(e), e.createdAt);
}
export async function listOutbox(): Promise<OutboxEntry[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ json: string }>('SELECT json FROM outbox ORDER BY created ASC');
  return rows.map(r => JSON.parse(r.json) as OutboxEntry);
}
export async function updateOutbox(e: OutboxEntry) {
  const db = await getDb();
  await db.runAsync('UPDATE outbox SET json = ? WHERE id = ?', JSON.stringify(e), e.id);
}
export async function removeOutbox(ids: string[]) {
  if (!ids.length) return;
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    for (const id of ids) await db.runAsync('DELETE FROM outbox WHERE id = ?', id);
  });
}

export async function getMeta(key: string): Promise<string | null> {
  const db = await getDb();
  return (await db.getFirstAsync<{ value: string }>('SELECT value FROM meta WHERE key = ?', key))?.value ?? null;
}
export async function setMeta(key: string, value: string) {
  const db = await getDb();
  await db.runAsync('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, value);
}

/** Erases the offline copy and its key (used after a revoked device or account deletion). */
export async function wipeLocal() {
  try {
    const db = await (dbPromise ?? Promise.resolve(null));
    await db?.closeAsync();
  } catch {}
  dbPromise = null;
  try { await SQLite.deleteDatabaseAsync(DB_NAME); } catch {}
  await SecureStore.deleteItemAsync(KEY_NAME).catch(() => {});
}
