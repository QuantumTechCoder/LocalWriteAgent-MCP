import { randomInt } from 'node:crypto';

const ALPHANUMERIC_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Validate that a session key is exactly 10 uppercase alphanumeric characters
 * and has at least 8 distinct characters (entropy check).
 */
export function isValidSessionKey(key: string): boolean {
  if (!/^[A-Z0-9]{10}$/.test(key)) {
    return false;
  }
  const uniqueChars = new Set(key);
  return uniqueChars.size >= 8;
}

/**
 * Generate a cryptographically secure 10-character uppercase alphanumeric key
 * guaranteed to pass the entropy check.
 */
export function generateSessionKey(): string {
  while (true) {
    let key = '';
    for (let i = 0; i < 10; i++) {
      const index = randomInt(0, ALPHANUMERIC_CHARS.length);
      key += ALPHANUMERIC_CHARS[index];
    }
    if (isValidSessionKey(key)) {
      return key;
    }
  }
}
