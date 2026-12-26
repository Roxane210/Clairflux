import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const HKDF_SALT = Buffer.from('clairflux-app-secrets-v1', 'utf8');
const HKDF_INFO = Buffer.from('aes-256-gcm', 'utf8');
const KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const PAYLOAD_PREFIX_V1 = 'v1';
const PAYLOAD_PREFIX_V2 = 'v2';

export interface SecretCryptoOptions {
  readonly aad?: string | undefined;
}

function deriveAesKey(masterToken: string): Buffer {
  const trimmed = masterToken.trim();
  if (trimmed.length < 16) {
    throw new Error('Le jeton maître de chiffrement doit contenir au moins 16 caractères.');
  }
  const derived = hkdfSync(
    'sha256',
    Buffer.from(trimmed, 'utf8'),
    HKDF_SALT,
    HKDF_INFO,
    KEY_LENGTH_BYTES,
  );
  return Buffer.from(derived);
}

/**
 * Encrypts a sensitive secret string with AES-256-GCM using a key derived via
 * HKDF-SHA256 from `masterToken` (e.g. `APP_SECRETS_ENCRYPTION_KEY` or `INTERNAL_WORKER_TOKEN`).
 * Writes `v2` payloads bound to `options.aad` when provided, or legacy `v1` without AAD.
 */
export function encryptSecret(
  plaintext: string,
  masterToken: string,
  options?: SecretCryptoOptions,
): string {
  const cleanPlaintext = plaintext.trim();
  if (cleanPlaintext.length === 0) {
    throw new Error('Le secret à chiffrer ne peut pas être vide.');
  }
  const aad = options?.aad?.trim();
  const useV2 = aad !== undefined && aad.length > 0;
  const key = deriveAesKey(masterToken);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  if (useV2) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const ciphertext = Buffer.concat([cipher.update(cleanPlaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const prefix = useV2 ? PAYLOAD_PREFIX_V2 : PAYLOAD_PREFIX_V1;
  return `${prefix}:${iv.toString('base64url')}:${authTag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/**
 * Decrypts a `v1:<iv>:<tag>:<ciphertext>` or `v2:<iv>:<tag>:<ciphertext>` payload
 * encrypted with `encryptSecret`.
 */
export function decryptSecret(
  encoded: string,
  masterToken: string,
  options?: SecretCryptoOptions,
): string {
  const parts = encoded.trim().split(':');
  const version = parts[0];
  if (
    parts.length !== 4 ||
    (version !== PAYLOAD_PREFIX_V1 && version !== PAYLOAD_PREFIX_V2)
  ) {
    throw new Error('Format de secret chiffré invalide.');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  if (!ivB64 || !tagB64 || !ctB64) {
    throw new Error('Composants de secret chiffré manquants.');
  }
  const key = deriveAesKey(masterToken);
  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(ctB64, 'base64url');

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error('Longueur IV ou tag d’authentification invalide.');
  }

  const decipher = createDecipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  if (version === PAYLOAD_PREFIX_V2) {
    const aad = options?.aad?.trim();
    if (!aad) {
      throw new Error('AAD requis pour déchiffrer un secret v2.');
    }
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return decrypted;
}

/**
 * Masks an API key keeping only the last 4 characters (`••••1234`) without exposing prefixes.
 */
export function maskApiKey(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 4) {
    return '••••';
  }
  return `••••${trimmed.slice(-4)}`;
}
