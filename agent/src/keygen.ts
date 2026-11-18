import { randomInt } from 'node:crypto';

const ALPHANUMERIC_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Generate a cryptographically secure 10-character uppercase alphanumeric key
 */
export function generateSessionKey(): string {
  let key = '';
  for (let i = 0; i < 10; i++) {
    const index = randomInt(0, ALPHANUMERIC_CHARS.length);
    key += ALPHANUMERIC_CHARS[index];
  }
  return key;
}

/**
 * Validate that a session key is exactly 10 uppercase alphanumeric characters
 */
export function isValidSessionKey(key: string): boolean {
  return /^[A-Z0-9]{10}$/.test(key);
}
