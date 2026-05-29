import { AiModelConfig } from '../types/ai';

const SECURE_MODELS_KEY = 'adb_fast_tools_models_secure_v1';
const LEGACY_MODELS_KEY = 'adb_fast_tools_models';
const SALT_KEY = 'adb_fast_tools_models_salt_v1';
const APP_SECRET = 'adb-fast-tools-model-store-v1';

type SecurePayload = {
  v: 1;
  iv: string;
  data: string;
};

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

function getOrCreateSalt(): Uint8Array {
  const existing = window.localStorage.getItem(SALT_KEY);
  if (existing) {
    try {
      return base64ToBytes(existing);
    } catch {
      // Ignore invalid local value and regenerate.
    }
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  window.localStorage.setItem(SALT_KEY, bytesToBase64(salt));
  return salt;
}

async function deriveAesKey(): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(APP_SECRET),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  const salt = getOrCreateSalt();
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: 150000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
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

export async function loadSecureModelConfigs(): Promise<{
  models: AiModelConfig[];
  migratedFromLegacy: boolean;
}> {
  const secureRaw = window.localStorage.getItem(SECURE_MODELS_KEY);
  if (secureRaw) {
    try {
      const payload = JSON.parse(secureRaw) as SecurePayload;
      if (payload?.v === 1 && payload.iv && payload.data) {
        const key = await deriveAesKey();
        const iv = base64ToBytes(payload.iv);
        const cipher = base64ToBytes(payload.data);
        const plainBuf = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv },
          key,
          cipher
        );
        const plainText = new TextDecoder().decode(plainBuf);
        const parsed = JSON.parse(plainText);
        return {
          models: sanitizeModels(parsed),
          migratedFromLegacy: false,
        };
      }
    } catch {
      // Fall back to legacy/plain data if secure payload is broken.
    }
  }

  const legacyRaw = window.localStorage.getItem(LEGACY_MODELS_KEY);
  if (!legacyRaw) {
    return { models: [], migratedFromLegacy: false };
  }

  try {
    const parsed = JSON.parse(legacyRaw);
    return {
      models: sanitizeModels(parsed),
      migratedFromLegacy: true,
    };
  } catch {
    return { models: [], migratedFromLegacy: false };
  }
}

export async function saveSecureModelConfigs(models: AiModelConfig[]): Promise<void> {
  const key = await deriveAesKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(models));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plain
  );
  const payload: SecurePayload = {
    v: 1,
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(encrypted)),
  };
  window.localStorage.setItem(SECURE_MODELS_KEY, JSON.stringify(payload));
  window.localStorage.removeItem(LEGACY_MODELS_KEY);
}
