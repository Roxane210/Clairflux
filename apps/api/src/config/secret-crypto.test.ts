import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, maskApiKey } from './secret-crypto.js';

const MASTER_TOKEN = 'test-internal-worker-token-min-32-chars-ok';
const OTHER_TOKEN = 'different-master-token-min-32-chars-ok';

describe('secret-crypto v1 & v2 (AAD authenticated AES-256-GCM)', () => {
  it('chiffre et déchiffre les secrets v1 rétrocompatibles sans AAD', () => {
    const encrypted = encryptSecret('AIzaSyTestLegacyKey1234', MASTER_TOKEN);
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(decryptSecret(encrypted, MASTER_TOKEN)).toBe('AIzaSyTestLegacyKey1234');
    // Calling decrypt with options.aad still reads legacy v1 payloads seamlessly
    expect(decryptSecret(encrypted, MASTER_TOKEN, { aad: 'gemini_api_key' })).toBe(
      'AIzaSyTestLegacyKey1234',
    );
  });

  it('chiffre en v2 avec AAD, rejette les mauvais AAD/clés/tags falsifiés', () => {
    const encryptedV2 = encryptSecret('AIzaSyTestV2BoundKey9876', MASTER_TOKEN, {
      aad: 'gemini_api_key',
    });
    expect(encryptedV2.startsWith('v2:')).toBe(true);

    expect(decryptSecret(encryptedV2, MASTER_TOKEN, { aad: 'gemini_api_key' })).toBe(
      'AIzaSyTestV2BoundKey9876',
    );
    expect(() => decryptSecret(encryptedV2, MASTER_TOKEN)).toThrow();
    expect(() => decryptSecret(encryptedV2, MASTER_TOKEN, { aad: 'wrong_key_name' })).toThrow();
    expect(() => decryptSecret(encryptedV2, OTHER_TOKEN, { aad: 'gemini_api_key' })).toThrow();

    const parts = encryptedV2.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:AAAA${parts[3]?.slice(4) ?? ''}`;
    expect(() => decryptSecret(tampered, MASTER_TOKEN, { aad: 'gemini_api_key' })).toThrow();
  });

  it('masque proprement les clés courtes ou longues via maskApiKey', () => {
    expect(maskApiKey('abc')).toBe('••••');
    expect(maskApiKey('sk-live-secret-4321')).toBe('••••4321');
  });
});
