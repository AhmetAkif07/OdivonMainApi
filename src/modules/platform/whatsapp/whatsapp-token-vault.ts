import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { decryptSecret, encryptSecret } from '../../payments/key-vault';

/**
 * Encryption at rest for customers' business tokens and registration PINs (AES-256-GCM, same
 * format as the payment key vault) with its own key, WHATSAPP_TOKENS_ENC_KEY (32 bytes, base64).
 */
function tokenKey(raw = process.env.WHATSAPP_TOKENS_ENC_KEY): Buffer {
  const key = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) {
    throw new AppException(ErrorCode.INVALID_STATUS, 'WhatsApp token encryption is not configured (WHATSAPP_TOKENS_ENC_KEY)');
  }
  return key;
}

export function tokenVaultConfigured(): boolean {
  try {
    tokenKey();
    return true;
  } catch {
    return false;
  }
}

export function sealToken(plain: string): string {
  return encryptSecret(plain, tokenKey());
}

export function openToken(sealed: string): string {
  return decryptSecret(sealed, tokenKey());
}
