import { WebSocket } from 'ws';
import chalk from 'chalk';
import { RpcHandler } from './rpcHandler.js';
import { JsonRpcRequest, JsonRpcResponse } from './types.js';

export interface TunnelClientOptions {
  relayUrl: string;
  sessionKey: string;
  rpcHandler: RpcHandler;
}

export class TunnelClient {
  private relayUrl: string;
  private sessionKey: string;
  private rpcHandler: RpcHandler;
  private ws: WebSocket | null = null;
  private isIntentionalClose = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(options: TunnelClientOptions) {
    this.relayUrl = options.relayUrl;
    this.sessionKey = options.sessionKey;
    this.rpcHandler = options.rpcHandler;
  }

  public connect(): void {
    this.isIntentionalClose = false;

    // Convert http/https to ws/wss if needed
    let wsUrl = this.relayUrl.trim();
    if (wsUrl.startsWith('http://')) {
      wsUrl = 'ws://' + wsUrl.substring(7);
    } else if (wsUrl.startsWith('https://')) {
      wsUrl = 'wss://' + wsUrl.substring(8);
    }

    const separator = wsUrl.includes('?') ? '&' : '?';
    const targetUrl = `${wsUrl.replace(/\/+$/, '')}/connect${separator}key=${this.sessionKey}`;

    console.log(chalk.dim(`Connecting to relay: ${wsUrl}...`));

    try {
      this.ws = new WebSocket(targetUrl);
    } catch (err) {
      console.error(chalk.red(`Failed to initialize WebSocket: ${err instanceof Error ? err.message : String(err)}`));
      this.scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      this.reconnectAttempt = 0;
      console.log(chalk.bold.green(`✔ Connected to relay! Tunnel is active with session key: ${chalk.cyan(this.sessionKey)}`));
      console.log(chalk.dim(`Waiting for tool invocations from Claude...\n`));
    });

    this.ws.on('message', async (data) => {
      let request: JsonRpcRequest;
      try {
        request = JSON.parse(data.toString());
      } catch {
        console.error(chalk.red(`Received malformed JSON message from relay.`));
        return;
      }

      if (request.method === 'tools/call' && request.id) {
        const toolName = request.params?.name || 'unknown';
        console.log(chalk.bold.blue(`▶ Tool call: ${chalk.white(toolName)} (id: ${request.id})`));

        const result = await this.rpcHandler.handleRequest(request);

        const response: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: request.id,
          result,
        };

        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify(response));
          const status = result.isError ? chalk.red('Failed / Denied') : chalk.green('Success');
          console.log(chalk.dim(`◀ Finished ${toolName} [${status}]\n`));
        }
      }
    });

    this.ws.on('ping', () => {
      // ws client automatically replies with pong, but we can verify here
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.pong();
      }
    });

    this.ws.on('close', (code, reason) => {
      const reasonStr = reason.toString();
      if (this.isIntentionalClose) {
        return;
      }

      if (code === 4009) {
        console.error(chalk.bold.red(`❌ Session key '${this.sessionKey}' is already active on the relay. Choose another key or terminate the existing session.`));
        process.exit(1);
      }

      if (code === 4000) {
        console.error(chalk.bold.red(`❌ Relay rejected session key format: ${reasonStr}`));
        process.exit(1);
      }

      console.warn(chalk.yellow(`⚠ Disconnected from relay (code=${code}${reasonStr ? `, reason=${reasonStr}` : ''}).`));
      this.scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      if (!this.isIntentionalClose) {
        console.error(chalk.red(`⚠ Relay connection error: ${err.message}`));
      }
    });
  }

  public close(): void {
    this.isIntentionalClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.isIntentionalClose) return;

    this.reconnectAttempt++;
    // Exponential backoff capped at 10s: 1s, 2s, 4s, 8s, 10s
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempt - 1), 10_000);

    console.log(chalk.dim(`Reconnecting in ${delay / 1000}s (Attempt #${this.reconnectAttempt})...`));

    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, delay);
  }
}
