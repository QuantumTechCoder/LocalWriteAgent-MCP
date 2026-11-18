import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { CONFIG } from './config.js';
import { sessionRegistry } from './registry.js';
import { JsonRpcRequest, JsonRpcResponse, ToolResult } from './types.js';

interface PendingRequest {
  resolve: (value: ToolResult) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
  sessionKey: string;
  toolName: string;
  startTime: number;
}

export class RpcDispatcher {
  private pendingRequests = new Map<string, PendingRequest>();

  /**
   * Forward a tool call to the agent connected with sessionKey.
   * Returns a promise that resolves with the ToolResult or rejects on error/timeout.
   */
  public async dispatchTool(
    sessionKey: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<ToolResult> {
    const ws = sessionRegistry.get(sessionKey);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `[LocalWriteAgent Relay] No active local agent connected with session key '${sessionKey}'. Please ensure your local CLI agent is running and connected.`,
          },
        ],
      };
    }

    const requestId = randomUUID();
    const startTime = Date.now();

    // Zero-knowledge logging: log only metadata, never args or contents
    console.log(`[MCP -> Relay] Dispatched tool '${toolName}' (reqId: ${requestId}, session: ${sessionKey})`);

    const rpcMessage: JsonRpcRequest = {
      jsonrpc: '2.0',
      id: requestId,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: args,
      },
    };

    return new Promise<ToolResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        console.warn(`[Relay] Request timeout (45s) for tool '${toolName}' (reqId: ${requestId}, session: ${sessionKey})`);
        resolve({
          isError: true,
          content: [
            {
              type: 'text',
              text: `[LocalWriteAgent Relay] Request timed out waiting for local agent response (45s timeout expired). If an interactive permission prompt was displayed in the terminal, it was not answered in time.`,
            },
          ],
        });
      }, CONFIG.REQUEST_TIMEOUT_MS);

      this.pendingRequests.set(requestId, {
        resolve,
        reject,
        timer,
        sessionKey,
        toolName,
        startTime,
      });

      try {
        ws.send(JSON.stringify(rpcMessage));
      } catch (err) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        resolve({
          isError: true,
          content: [
            {
              type: 'text',
              text: `[LocalWriteAgent Relay] Failed to send request over WebSocket: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        });
      }
    });
  }

  /**
   * Handle incoming message from an agent WebSocket.
   * If it matches a pending request, resolve it.
   */
  public handleMessage(data: string, sessionKey: string): void {
    let response: JsonRpcResponse;
    try {
      response = JSON.parse(data);
    } catch {
      console.warn(`[Relay] Invalid JSON received from agent on session: ${sessionKey}`);
      return;
    }

    if (!response.id) return;

    const idStr = String(response.id);
    const pending = this.pendingRequests.get(idStr);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pendingRequests.delete(idStr);

    const duration = Date.now() - pending.startTime;
    console.log(`[Relay -> MCP] Received result for '${pending.toolName}' in ${duration}ms (reqId: ${idStr}, session: ${sessionKey})`);

    if (response.error) {
      pending.resolve({
        isError: true,
        content: [
          {
            type: 'text',
            text: `[Local Agent Error ${response.error.code}] ${response.error.message}`,
          },
        ],
      });
      return;
    }

    if (response.result) {
      pending.resolve(response.result);
      return;
    }

    pending.resolve({
      isError: false,
      content: [{ type: 'text', text: 'Operation completed successfully.' }],
    });
  }

  /**
   * Abort all pending requests when a session disconnects
   */
  public abortSessionRequests(sessionKey: string, reason: string): void {
    for (const [id, pending] of this.pendingRequests.entries()) {
      if (pending.sessionKey === sessionKey) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(id);
        pending.resolve({
          isError: true,
          content: [
            {
              type: 'text',
              text: `[LocalWriteAgent Relay] Local agent disconnected while processing tool '${pending.toolName}' (${reason}).`,
            },
          ],
        });
      }
    }
  }
}

export const rpcDispatcher = new RpcDispatcher();
