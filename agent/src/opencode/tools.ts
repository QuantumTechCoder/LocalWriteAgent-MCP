import type { ToolResult } from '../types.js';
import type { OpenCodeServerManager } from './server-manager.js';
import { OpenCodeV2Backend } from './backend/v2.js';

export function openCodeError(code: string, message: string, retryable = false): ToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message, retryable }) }] };
}

export async function openCodeHealth(manager?: OpenCodeServerManager, activeTasks?: () => Promise<number>): Promise<ToolResult> {
  if (!manager) return openCodeError('OPENCODE_DISABLED', 'OpenCode is disabled on the local CLI.');
  try {
    const health = await manager.health();
    return openCodeJson({ ...health, working_dir: process.cwd(), active_tasks: activeTasks ? await activeTasks() : 0 });
  } catch {
    return openCodeError('OPENCODE_UNAVAILABLE', 'Unable to check the local OpenCode server.', true);
  }
}

export async function openCodeDiscovery(
  name: 'opencode_list_agents' | 'opencode_list_models',
  args: Record<string, unknown>,
  manager?: OpenCodeServerManager,
): Promise<ToolResult> {
  if (!manager) return openCodeError('OPENCODE_DISABLED', 'OpenCode is disabled on the local CLI.');
  if (args.working_dir !== undefined) {
    return openCodeError('UNSUPPORTED_BY_OPENCODE', 'Workspace-specific discovery is not enabled.');
  }
  const cursor = args.cursor ?? '0';
  if (typeof cursor !== 'string' || !/^(0|[1-9]\d{0,8})$/.test(cursor)) {
    return openCodeError('INVALID_STATE', 'Invalid discovery cursor.');
  }
  try {
    const server = await manager.ownedConnection();
    if (!server) {
      return openCodeError('OPENCODE_UNAVAILABLE', 'Discovery requires a LocalWriteAgent-owned OpenCode v2.4.5 server.', true);
    }
    const backend = new OpenCodeV2Backend(server.url, server.password);
    const offset = Number(cursor);
    if (name === 'opencode_list_agents') {
      const agents = await backend.listAgents();
      return openCodeJson({
        agents: agents.slice(offset, offset + 20).map((agent) => ({
          id: agent.id, mode: agent.mode, description: agent.description.slice(0, 200),
        })),
        next_cursor: offset + 20 < agents.length ? String(offset + 20) : null,
      });
    }
    const result = await backend.listModels();
    return openCodeJson({
      default: result.default,
      models: result.models.slice(offset, offset + 100),
      next_cursor: offset + 100 < result.models.length ? String(offset + 100) : null,
    });
  } catch {
    return openCodeError('OPENCODE_UNAVAILABLE', 'OpenCode discovery was unavailable.', true);
  }
}

export function openCodeJson(payload: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}
