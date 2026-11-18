import { CONFIG } from './config.js';

interface RateLimitRecord {
  attempts: number[];
  blockedUntil: number;
}

export class RateLimiter {
  private records = new Map<string, RateLimitRecord>();

  /**
   * Check if an IP is currently blocked
   */
  public isBlocked(ip: string): boolean {
    const now = Date.now();
    const record = this.records.get(ip);
    if (!record) return false;

    if (record.blockedUntil > now) {
      return true;
    }

    // Clean up old attempts
    record.attempts = record.attempts.filter(t => now - t < CONFIG.RATE_LIMIT_WINDOW_MS);
    if (record.attempts.length === 0) {
      this.records.delete(ip);
    }
    return false;
  }

  /**
   * Record a failed session key lookup attempt
   */
  public recordFailedAttempt(ip: string): { blocked: boolean; remainingAttempts: number } {
    const now = Date.now();
    let record = this.records.get(ip);
    if (!record) {
      record = { attempts: [], blockedUntil: 0 };
      this.records.set(ip, record);
    }

    // Filter attempts inside the window
    record.attempts = record.attempts.filter(t => now - t < CONFIG.RATE_LIMIT_WINDOW_MS);
    record.attempts.push(now);

    if (record.attempts.length >= CONFIG.MAX_FAILED_ATTEMPTS) {
      record.blockedUntil = now + CONFIG.RATE_LIMIT_WINDOW_MS;
      return { blocked: true, remainingAttempts: 0 };
    }

    return {
      blocked: false,
      remainingAttempts: CONFIG.MAX_FAILED_ATTEMPTS - record.attempts.length,
    };
  }

  /**
   * Reset attempts for an IP (e.g. after a valid session key)
   */
  public reset(ip: string): void {
    this.records.delete(ip);
  }
}

export const rateLimiter = new RateLimiter();
