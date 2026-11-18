export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: {
    name?: string;
    arguments?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

export interface ToolContentItem {
  type: 'text';
  text: string;
}

export interface ToolResult {
  [x: string]: unknown;
  content: ToolContentItem[];
  isError?: boolean;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number;
  result?: ToolResult;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface SessionInfo {
  sessionKey: string;
  connectedAt: Date;
  remoteAddress: string;
  lastPingAt?: Date;
  isAlive: boolean;
}
