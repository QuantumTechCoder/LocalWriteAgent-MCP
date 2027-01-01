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

export type AccessType = 'read' | 'write' | 'both';

export interface CliOptions {
  dir: string;
  autoApprove: boolean;
  filter: boolean;
  trackedOnly: boolean;
  relay: string;
  key?: string;
  opencodeReview?: string;
  maxUndo: number;
}
