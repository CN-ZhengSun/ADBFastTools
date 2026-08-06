import { AiModelConfig } from '../types/ai';

const SECURE_MODELS_KEY = 'adb_fast_tools_models_secure_v2';
const LEGACY_SECURE_MODELS_KEY = 'adb_fast_tools_models_secure_v1';
const LEGACY_MODELS_KEY = 'adb_fast_tools_models';
const LEGACY_SALT_KEY = 'adb_fast_tools_models_salt_v1';
const DB_NAME = 'adb_fast_tools_model_store';
const DB_STORE = 'keys';
const DB_KEY_ID = 'models_key_v1';

type SecurePayload = {
  v: 2;
  iv: string;
  data: string;
};

type ElectronSecureStoreResult = {
  success: boolean;
  raw?: string | null;
  error?: string;
};

declare global {
  interface Window {
    adbSecureStore?: {
      getModels: () => Promise<ElectronSecureStoreResult>;
      setModels: (rawJson: string) => Promise<ElectronSecureStoreResult>;
    };
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function sanitizeModels(input: unknown): AiModelConfig[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter(
      (item) =>
        item &&
        typeof item.id === 'string' &&
        typeof item.modelName === 'string' &&
        typeof item.apiKey === 'string' &&
        (typeof item.baseUrl === 'string' || typeof item.baseUrl === 'undefined')
    )
    .map((item) => ({
      id: item.id,
      modelName: item.modelName,
      apiKey: item.apiKey,
      baseUrl: item.baseUrl,
    }));
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开 IndexedDB'));
  });
}

function dbGet<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly');
    const req = tx.objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error || new Error('读取 IndexedDB 失败'));
  });
}

function dbPut(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('写入 IndexedDB 失败'));
  });
}

async function getOrCreateBrowserKey(): Promise<CryptoKey> {
  const db = await openKeyDb();
  try {
    const existing = await dbGet<CryptoKey>(db, DB_KEY_ID);
    if (existing) return existing;
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
    await dbPut(db, DB_KEY_ID, key);
    return key;
  } finally {
    db.close();
  }
}

async function loadBrowserModels(): Promise<AiModelConfig[]> {
  const secureRaw = window.localStorage.getItem(SECURE_MODELS_KEY);
  if (secureRaw) {
    const payload = JSON.parse(secureRaw) as SecurePayload;
    if (payload?.v === 2 && payload.iv && payload.data) {
      const key = await getOrCreateBrowserKey();
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(payload.iv) },
        key,
        base64ToBytes(payload.data)
      );
      return sanitizeModels(JSON.parse(new TextDecoder().decode(plainBuf)));
    }
  }
  return [];
}

async function saveBrowserModels(models: AiModelConfig[]): Promise<void> {
  const key = await getOrCreateBrowserKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(models))
  );
  const payload: SecurePayload = {
    v: 2,
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(encrypted)),
  };
  window.localStorage.setItem(SECURE_MODELS_KEY, JSON.stringify(payload));
  window.localStorage.removeItem(LEGACY_MODELS_KEY);
  window.localStorage.removeItem(LEGACY_SECURE_MODELS_KEY);
  window.localStorage.removeItem(LEGACY_SALT_KEY);
}

function loadLegacyModels(): AiModelConfig[] {
  const legacyRaw = window.localStorage.getItem(LEGACY_MODELS_KEY);
  if (!legacyRaw) return [];
  try {
    return sanitizeModels(JSON.parse(legacyRaw));
  } catch {
    return [];
  }
}

export async function loadSecureModelConfigs(): Promise<{
  models: AiModelConfig[];
  migratedFromLegacy: boolean;
}> {
  if (window.adbSecureStore) {
    const stored = await window.adbSecureStore.getModels();
    if (stored.success && stored.raw) {
      return {
        models: sanitizeModels(JSON.parse(stored.raw)),
        migratedFromLegacy: false,
      };
    }

    const browserModels = await loadBrowserModels().catch(() => []);
    const legacyModels = loadLegacyModels();
    const models = browserModels.length > 0 ? browserModels : legacyModels;
    if (models.length > 0) {
      await window.adbSecureStore.setModels(JSON.stringify(models));
      window.localStorage.removeItem(SECURE_MODELS_KEY);
      window.localStorage.removeItem(LEGACY_SECURE_MODELS_KEY);
      window.localStorage.removeItem(LEGACY_MODELS_KEY);
      window.localStorage.removeItem(LEGACY_SALT_KEY);
      return { models, migratedFromLegacy: true };
    }
    return { models: [], migratedFromLegacy: false };
  }

  const browserModels = await loadBrowserModels().catch(() => []);
  if (browserModels.length > 0) {
    return { models: browserModels, migratedFromLegacy: false };
  }

  const legacyModels = loadLegacyModels();
  if (legacyModels.length > 0) {
    await saveBrowserModels(legacyModels);
    return { models: legacyModels, migratedFromLegacy: true };
  }
  return { models: [], migratedFromLegacy: false };
}

export async function saveSecureModelConfigs(models: AiModelConfig[]): Promise<void> {
  const safeModels = sanitizeModels(models);
  if (window.adbSecureStore) {
    const result = await window.adbSecureStore.setModels(JSON.stringify(safeModels));
    if (!result.success) {
      throw new Error(result.error || '保存模型配置失败');
    }
    return;
  }
  await saveBrowserModels(safeModels);
}
