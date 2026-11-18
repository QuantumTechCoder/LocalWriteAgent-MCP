import { WebSocket } from 'ws';
import { CONFIG } from './config.js';
import { SessionInfo } from './types.js';

export class SessionRegistry {
  private sessions = new Map<string, WebSocket>();
  private metadata = new Map<string, SessionInfo>();

  /**
   * Validate session key format: /^[A-Z0-9]{10}$/
   */
  public isValidKey(key: string): boolean {
    return CONFIG.KEY_REGEX.test(key);
  }

  /**
   * Register a new agent WebSocket connection with a given key.
   * Rejects duplicate key claims while a session is active.
   */
  public register(key: string, ws: WebSocket, remoteAddress: string): { success: boolean; reason?: string } {
    if (!this.isValidKey(key)) {
      return { success: false, reason: 'Invalid key format. Must be 10 uppercase alphanumeric characters.' };
    }

    if (this.sessions.has(key)) {
      return { success: false, reason: 'Session key already in use by another active connection.' };
    }

    this.sessions.set(key, ws);
    this.metadata.set(key, {
      sessionKey: key,
      connectedAt: new Date(),
      remoteAddress,
      isAlive: true,
    });

    return { success: true };
  }

  /**
   * Unregister a session key
   */
  public unregister(key: string): void {
    this.sessions.delete(key);
    this.metadata.delete(key);
  }

  /**
   * Get active WebSocket for a session key
   */
  public get(key: string): WebSocket | undefined {
    return this.sessions.get(key);
  }

  /**
   * Check if a session key is currently active
   */
  public has(key: string): boolean {
    return this.sessions.has(key);
  }

  /**
   * Get metadata for a session
   */
  public getInfo(key: string): SessionInfo | undefined {
    return this.metadata.get(key);
  }

  /**
   * Return total count of active sessions
   */
  public count(): number {
    return this.sessions.size;
  }

  /**
   * Iterate over all active sessions (for heartbeat)
   */
  public getAll(): Array<{ key: string; ws: WebSocket; info: SessionInfo }> {
    const list: Array<{ key: string; ws: WebSocket; info: SessionInfo }> = [];
    for (const [key, ws] of this.sessions.entries()) {
      const info = this.metadata.get(key);
      if (info) {
        list.push({ key, ws, info });
      }
    }
    return list;
  }
}

export const sessionRegistry = new SessionRegistry();
