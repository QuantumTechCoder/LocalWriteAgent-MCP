export interface AgentInfo {
  id: string;
  mode: 'primary' | 'subagent' | 'all';
  description: string;
}

export interface ModelInfo {
  provider: string;
  model: string;
}

export interface TokenUsage {
  input: number | null;
  output: number | null;
  reasoning: number | null;
  cache_read: number | null;
  cache_write: number | null;
  total: number | null;
  cost_usd: number | null;
  cost_source: 'reported' | 'unavailable';
  provider: string | null;
  model: string | null;
}

export interface OpenCodeBackend {
  listAgents(): Promise<AgentInfo[]>;
  listModels(): Promise<{ default: ModelInfo | null; models: ModelInfo[] }>;
  createSession(directory: string, options: { sessionId?: string; title?: string; agent: string; model: ModelInfo | null }): Promise<string>;
  sessionUsage(sessionId: string): Promise<TokenUsage>;
  closeSession(sessionId: string, mode: 'archive' | 'delete'): Promise<boolean>;
  compactSession(sessionId: string): Promise<boolean>;
}

export interface TaskTurn {
  outcome: 'succeeded' | 'failed' | 'interrupted';
  finish?: string;
  summary: string;
  usage?: TokenUsage;
}

export interface TaskBudget {
  maxTokens: number | null;
  maxCost: number | null;
}

export function exceedsBudget(usage: TokenUsage, budget: TaskBudget): boolean {
  return (usage.total !== null && budget.maxTokens !== null && usage.total > budget.maxTokens) ||
    (usage.cost_usd !== null && budget.maxCost !== null && usage.cost_usd > budget.maxCost);
}

export interface TaskBackend {
  prepareTask(sessionId: string, agent: string, model: ModelInfo | null, signal: AbortSignal): Promise<void>;
  runTurn(sessionId: string, messageId: string, text: string, signal: AbortSignal,
    progress: (type: string, text: string) => Promise<void>, budget?: TaskBudget): Promise<TaskTurn>;
  recoverTurn(sessionId: string, messageId: string, signal: AbortSignal,
    progress: (type: string, text: string) => Promise<void>, budget?: TaskBudget): Promise<TaskTurn>;
  findTurn(sessionId: string, messageId: string, signal: AbortSignal): Promise<TaskTurn | null>;
  interrupt(sessionId: string): Promise<void>;
  sessionUsage(sessionId: string): Promise<TokenUsage>;
}

export class OpenCodeDiscoveryError extends Error {
  readonly code = 'OPENCODE_UNAVAILABLE';

  constructor() {
    super('OpenCode discovery was unavailable.');
  }
}
