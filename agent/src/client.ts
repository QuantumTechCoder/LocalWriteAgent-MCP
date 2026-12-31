import { WebSocket } from 'ws';
import chalk from 'chalk';
import { RpcHandler } from './rpcHandler.js';
import { JsonRpcRequest, JsonRpcResponse } from './types.js';
import {
  computeToolsManifestHash, EXPECTED_MCP_TOOLS, McpToolDefinition, verifyRelayToolManifest,
} from './security/toolManifest.js';
import { openCodeError } from './opencode/tools.js';
import { verifyOpenCodeManifest, verifyOpenCodeTestsManifest } from './opencode/manifest.js';
import { tuiApp } from './tui/app.js';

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

    // Connect to /connect endpoint without putting key in query parameter (C1)
    const targetUrl = `${wsUrl.replace(/\/+$/, '')}/connect`;

    console.log(chalk.dim(`Connecting to relay: ${wsUrl}...`));

    try {
      // Advertise OpenCode only after local opt-in; old relays can ignore the header.
      this.ws = new WebSocket(targetUrl, {
        headers: {
          Authorization: `Bearer ${this.sessionKey}`,
          ...(this.rpcHandler.hasOpenCode() ? { 'X-LocalWriteAgent-OpenCode': '1', 'X-LocalWriteAgent-OpenCode-Tests': '1' } : {}),
        },
      });
    } catch (err) {
      console.error(chalk.red(`Failed to initialize WebSocket: ${err instanceof Error ? err.message : String(err)}`));
      this.scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      this.reconnectAttempt = 0;
      tuiApp.setStatus({ relayConnected: true });
      console.log(chalk.bold.green(`✔ Connected to relay! Tunnel is active.`));
      console.log(chalk.dim(`Waiting for tool invocations from Claude...\n`));
    });

    const socket = this.ws;
    let openCodeManifestVerified = false;
    let openCodeTestsVerified = false;
    let verifiedOpenCodeTools: unknown[] = [];
    let verifiedOpenCodeTests: unknown[] = [];
    socket.on('message', async (data) => {
      let request: JsonRpcRequest;
      try {
        request = JSON.parse(data.toString());
      } catch {
        console.error(chalk.red(`Received malformed JSON message from relay.`));
        return;
      }

      // Relay tool manifest verification (Anti-Tool-Poisoning / TOFU)
      if (request.method === 'relay/tools_manifest') {
        const params = (request.params || {}) as {
          tools?: McpToolDefinition[]; sha256?: string; opencode_tools?: unknown; opencode_tests?: unknown;
        };
        const check = verifyRelayToolManifest(this.relayUrl, params.tools || [], params.sha256);
        if (!check.valid) {
          console.error(chalk.bold.red('\n🚨 SECURITY ALERT: RELAY TOOL MANIFEST VERIFICATION FAILED!'));
          console.error(chalk.red(`   ${check.reason}`));
          if (check.changedTools && check.changedTools.length > 0) {
            console.error(chalk.yellow(`   Tampered/Unexpected Tools: ${check.changedTools.join(', ')}`));
          }
          console.error(chalk.red('   Refusing connection to protect against MCP tool poisoning / rug pull.\n'));
          this.close();
          process.exit(1);
        }
        openCodeManifestVerified = this.rpcHandler.hasOpenCode() && verifyOpenCodeManifest(params.opencode_tools);
        openCodeTestsVerified = openCodeManifestVerified && verifyOpenCodeTestsManifest(params.opencode_tests);
        verifiedOpenCodeTools = openCodeManifestVerified && Array.isArray(params.opencode_tools) ? params.opencode_tools : [];
        verifiedOpenCodeTests = openCodeTestsVerified && Array.isArray(params.opencode_tests) ? params.opencode_tests : [];
        console.log(chalk.dim(`✔ Verified relay MCP tool manifest (sha256: ${check.actualHash.slice(0, 12)}...)`));
        return;
      }

      // CLI-owned tools/list (closes split-view relay gap when session is bound)
      if (request.method === 'tools/list' && request.id) {
        const tools = [...EXPECTED_MCP_TOOLS, ...verifiedOpenCodeTools, ...verifiedOpenCodeTests] as McpToolDefinition[];
        const manifestSha256 = computeToolsManifestHash(tools);
        const toolHashes = Object.fromEntries(tools.map((t) => [t.name, computeToolsManifestHash([t])]));
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: { tools, _meta: { manifest_sha256: manifestSha256, tool_hashes: toolHashes } },
          }));
        }
        return;
      }

      // Application-level ping/pong (M9)
      if (request.method === 'ping') {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'pong' }));
        }
        return;
      }

      // Relay timeout cancellation (H2)
      if (request.method === 'tools/cancel') {
        const cancelId = (request.params as { id?: string | number })?.id || request.id;
        if (cancelId) {
          console.log(chalk.yellow(`⚠ Request ${cancelId} was cancelled by relay (timeout).`));
          this.rpcHandler.cancelRequest(cancelId);
        }
        return;
      }

      if (request.method === 'tools/call' && request.id) {
        const toolName = request.params?.name || 'unknown';
        console.log(chalk.bold.blue(`▶ Tool call: ${chalk.white(toolName)} (id: ${request.id})`));

        const allowed = toolName === 'opencode_run_tests' ? openCodeTestsVerified : openCodeManifestVerified;
        const key = request.params?.arguments?.session_key;
        const verified = allowed && typeof key === 'string' && key.toUpperCase() === this.sessionKey.toUpperCase();
        const result = typeof toolName === 'string' && toolName.startsWith('opencode_') && !verified
          ? openCodeError('OPENCODE_UNAVAILABLE', 'The current relay connection has not been verified.')
          : await this.rpcHandler.handleRequest(request);

        const response: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: request.id,
          result,
        };

        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify(response));
          const status = result.isError ? chalk.red('Failed / Denied') : chalk.green('Success');
          console.log(chalk.dim(`◀ Finished ${toolName} [${status}]\n`));
        }
      }
    });

    this.ws.on('ping', () => {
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
        console.error(chalk.bold.red(`❌ Session key is already active on the relay. Choose another key or terminate the existing session.`));
        process.exit(1);
      }

      if (code === 4000) {
        console.error(chalk.bold.red(`❌ Relay rejected session key: ${reasonStr}`));
        process.exit(1);
      }

      if (code === 4001) {
        console.error(chalk.bold.red(`❌ Relay session expired: ${reasonStr}`));
        process.exit(1);
      }

      if (code === 4008) {
        console.error(chalk.bold.red(`❌ Relay capacity reached (max active tunnels). Please retry later.`));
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

  public rotateSessionKey(newKey: string): void {
    // 1. Immediately notify relay to purge old key before closing socket
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'relay/revoke_key' }));
      } catch {
        // ignore send errors on closing socket
      }
    }
    // 2. Synchronously invalidate old key locally
    this.sessionKey = newKey;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.isIntentionalClose = true;
    if (this.ws) {
      try {
        this.ws.close(1000, 'Session key rotated');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.isIntentionalClose = false;
    this.reconnectAttempt = 0;
    tuiApp.setStatus({ relayConnected: false, sessionKey: newKey });
    this.connect();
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
