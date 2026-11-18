import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import express, { Request, Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { CONFIG } from './config.js';
import { sessionRegistry } from './registry.js';
import { heartbeatManager } from './heartbeat.js';
import { rpcDispatcher } from './dispatcher.js';
import { createMcpServer } from './mcpServer.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const app = express();
app.use(express.json());

// In-memory MCP client sessions (Claude.ai -> Relay)
interface McpClientSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
}
const mcpClientSessions = new Map<string, McpClientSession>();

// Health check endpoint
app.get(['/', '/health'], (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'LocalWriteAgent-MCP Relay',
    activeAgentSessions: sessionRegistry.count(),
    activeMcpSessions: mcpClientSessions.size,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// MCP POST handler (Streamable HTTP)
app.post('/mcp', async (req: Request, res: Response): Promise<void> => {
  try {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;

    if (sessionId && mcpClientSessions.has(sessionId)) {
      const session = mcpClientSessions.get(sessionId)!;
      await session.transport.handleRequest(req, res, req.body);
      return;
    }

    if (isInitializeRequest(req.body)) {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
      });

      const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress;
      const server = createMcpServer(clientIp);

      await server.connect(transport);

      transport.onclose = () => {
        if (transport.sessionId) {
          mcpClientSessions.delete(transport.sessionId);
        }
      };

      await transport.handleRequest(req, res, req.body);

      if (transport.sessionId) {
        mcpClientSessions.set(transport.sessionId, { transport, server });
      }
      return;
    }

    if (sessionId) {
      res.status(404).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'MCP session not found or expired' },
        id: null,
      });
      return;
    }

    res.status(400).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Bad Request: No valid session ID provided and not an initialize request' },
      id: null,
    });
  } catch (error) {
    console.error('[MCP Error]', error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error processing MCP request' },
        id: null,
      });
    }
  }
});

// MCP GET handler (SSE streaming)
app.get('/mcp', async (req: Request, res: Response): Promise<void> => {
  try {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (!sessionId || !mcpClientSessions.has(sessionId)) {
      res.status(404).send('Session not found or missing mcp-session-id header');
      return;
    }

    const session = mcpClientSessions.get(sessionId)!;
    await session.transport.handleRequest(req, res);
  } catch (error) {
    console.error('[MCP SSE Error]', error);
    if (!res.headersSent) {
      res.status(500).send('Error establishing SSE stream');
    }
  }
});

// MCP DELETE handler (Session termination)
app.delete('/mcp', async (req: Request, res: Response): Promise<void> => {
  try {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    if (!sessionId || !mcpClientSessions.has(sessionId)) {
      res.status(404).send('Session not found');
      return;
    }

    const session = mcpClientSessions.get(sessionId)!;
    await session.transport.handleRequest(req, res);
    mcpClientSessions.delete(sessionId);
  } catch (error) {
    console.error('[MCP Delete Error]', error);
    if (!res.headersSent) {
      res.status(500).send('Error closing session');
    }
  }
});

// Create HTTP server
const httpServer = createServer(app);

// WebSocket server on /connect
const wss = new WebSocketServer({ noServer: true });

httpServer.on('upgrade', (req, socket, head) => {
  const urlObj = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);

  if (urlObj.pathname === '/connect') {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  } else {
    socket.destroy();
  }
});

wss.on('connection', (ws: WebSocket, req) => {
  const urlObj = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
  const key = urlObj.searchParams.get('key')?.toUpperCase() || '';
  const remoteAddress =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    req.socket.remoteAddress ||
    'unknown';

  // Validate key format
  if (!sessionRegistry.isValidKey(key)) {
    console.warn(`[WSS] Rejected connection with invalid key format: '${key}' from ${remoteAddress}`);
    ws.close(4000, 'Invalid key format. Must be 10 uppercase alphanumeric characters.');
    return;
  }

  // Register session
  const regResult = sessionRegistry.register(key, ws, remoteAddress);
  if (!regResult.success) {
    console.warn(`[WSS] Rejected duplicate key: '${key}' from ${remoteAddress}`);
    ws.close(4009, regResult.reason || 'Session key already in use');
    return;
  }

  console.log(`[WSS] Connected agent session '${key}' from ${remoteAddress} (Total active: ${sessionRegistry.count()})`);

  // Handle pong for heartbeat
  ws.on('pong', () => {
    const info = sessionRegistry.getInfo(key);
    if (info) {
      info.isAlive = true;
    }
  });

  // Handle incoming messages from local agent
  ws.on('message', (data) => {
    rpcDispatcher.handleMessage(data.toString(), key);
  });

  // Handle disconnection
  const cleanup = (reason: string) => {
    if (sessionRegistry.has(key)) {
      sessionRegistry.unregister(key);
      rpcDispatcher.abortSessionRequests(key, reason);
      console.log(`[WSS] Disconnected session '${key}' (${reason}). Active sessions: ${sessionRegistry.count()}`);
    }
  };

  ws.on('close', (code, reason) => {
    cleanup(`Socket closed: code=${code}, reason=${reason.toString() || 'none'}`);
  });

  ws.on('error', (err) => {
    cleanup(`Socket error: ${err.message}`);
  });
});

// Start heartbeat timer
heartbeatManager.start();

// Start HTTP server
httpServer.listen(CONFIG.PORT, () => {
  console.log(`=================================================`);
  console.log(` LocalWriteAgent-MCP Relay listening on port ${CONFIG.PORT}`);
  console.log(` Remote MCP Endpoint: POST/GET http://localhost:${CONFIG.PORT}/mcp`);
  console.log(` WebSocket Tunnel:    WSS /connect?key=<10_CHAR_KEY>`);
  console.log(`=================================================`);
});

// Graceful shutdown
const shutdown = () => {
  console.log('\n[Relay] Shutting down gracefully...');
  heartbeatManager.stop();
  httpServer.close(() => {
    console.log('[Relay] HTTP server closed.');
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
