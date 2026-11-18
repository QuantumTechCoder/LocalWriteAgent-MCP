import { WebSocket } from 'ws';
import { CONFIG } from './config.js';
import { sessionRegistry } from './registry.js';

export class HeartbeatManager {
  private timer: NodeJS.Timeout | null = null;

  public start(): void {
    if (this.timer) return;

    this.timer = setInterval(() => {
      const activeSessions = sessionRegistry.getAll();

      for (const { key, ws, info } of activeSessions) {
        if (!info.isAlive) {
          console.log(`[Heartbeat] Terminating inactive socket for session: ${key}`);
          sessionRegistry.unregister(key);
          ws.terminate();
          continue;
        }

        // Mark as waiting for pong
        info.isAlive = false;
        info.lastPingAt = new Date();

        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        }
      }
    }, CONFIG.HEARTBEAT_INTERVAL_MS);

    // Ensure timer doesn't prevent Node process exit
    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const heartbeatManager = new HeartbeatManager();
