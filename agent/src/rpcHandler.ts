import { SandboxManager } from './security/sandbox.js';
import { PermissionEngine } from './security/permissions.js';
import { JsonRpcRequest, ToolResult, AccessType } from './types.js';
import { executeListTree } from './tools/listTree.js';
import { executeReadFile } from './tools/readFile.js';
import { executeWriteFile } from './tools/writeFile.js';
import { executePatchFile } from './tools/patchFile.js';
import { executeDeleteFile } from './tools/deleteFile.js';
import { executeRequestFolderAccess } from './tools/requestFolder.js';
import { promptQueue } from './prompt/interactive.js';
import type { OpenCodeServerManager } from './opencode/server-manager.js';
import { openCodeDiscovery, openCodeError, openCodeHealth } from './opencode/tools.js';
import type { OpenCodeSessionTools } from './opencode/session-tools.js';

async function approveOpenCode(name: string, scope: string, id: string | number, effect = 'This may start OpenCode or run work.',
  alwaysApproved: Set<string>): Promise<boolean> {
  if (alwaysApproved.has(scope)) return true;
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const timeout = setTimeout(() => promptQueue.cancel(id), 40_000);
  try {
    const question = `Allow ${name} in ${JSON.stringify(scope)}? ${effect} [y]es / [n]o / [a]lways for this workspace this session: `;
    const answer = (await promptQueue.ask(question, id)).toLowerCase();
    if (answer === 'a' || answer === 'always') {
      alwaysApproved.add(scope);
      return true;
    }
    return answer === 'y' || answer === 'yes';
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export class RpcHandler {
  private sandbox: SandboxManager;
  private permissions: PermissionEngine;
  private readonly alwaysApprovedOpenCodeWorkspaces = new Set<string>();

  constructor(sandbox: SandboxManager, permissions: PermissionEngine, private readonly openCode?: OpenCodeServerManager,
    private readonly openCodeSessions?: OpenCodeSessionTools) {
    this.sandbox = sandbox;
    this.permissions = permissions;
  }

  public hasOpenCode(): boolean {
    return this.openCode !== undefined;
  }

  public cancelRequest(requestId: string | number): void {
    promptQueue.cancel(requestId);
  }

  public async handleRequest(request: JsonRpcRequest): Promise<ToolResult> {
    const toolName = request.params?.name ?? '';
    const args = (request.params?.arguments || {}) as Record<string, unknown>;
    const reqId = request.id;

    const approve = (directory: string, effect?: string) => approveOpenCode(
      toolName, directory, reqId, effect, this.alwaysApprovedOpenCodeWorkspaces);

    try {
      switch (toolName) {
        case 'opencode_health':
        case 'opencode_list_agents':
        case 'opencode_list_models':
          if (this.openCode && !await approve('local server')) {
            return openCodeError('OPENCODE_PERMISSION_DENIED', 'Local approval was not granted.');
          }
          if (toolName === 'opencode_health') {
            return await openCodeHealth(this.openCode, () => this.openCodeSessions?.activeTasks() ?? Promise.resolve(0));
          }
          return await openCodeDiscovery(toolName, args, this.openCode);

        case 'opencode_create_session':
        case 'opencode_list_sessions':
        case 'opencode_get_session':
        case 'opencode_close_session':
        case 'opencode_run_task':
        case 'opencode_run_tests':
        case 'opencode_get_status':
        case 'opencode_get_progress':
        case 'opencode_abort_task':
        case 'opencode_get_result':
        case 'opencode_get_logs':
        case 'opencode_get_diff':
        case 'opencode_get_usage':
        case 'opencode_retry_task':
        case 'opencode_compact_context':
          return this.openCodeSessions
            ? await this.openCodeSessions.handle(toolName, args, approve)
            : openCodeError('OPENCODE_DISABLED', 'OpenCode is disabled on the local CLI.');

        case 'list_tree':
          return await executeListTree(
            args as { dir_path?: string; max_depth?: number },
            this.sandbox,
            this.permissions,
            reqId
          );

        case 'read_file':
          return await executeReadFile(
            args as { file_path: string; start_line?: number; end_line?: number },
            this.sandbox,
            this.permissions,
            reqId
          );

        case 'write_file':
          return await executeWriteFile(
            args as { file_path: string; content: string },
            this.sandbox,
            this.permissions,
            reqId
          );

        case 'patch_file':
          return await executePatchFile(
            args as { file_path: string; target_text: string; replacement_text: string },
            this.sandbox,
            this.permissions,
            reqId
          );

        case 'delete_file':
          return await executeDeleteFile(
            args as { file_path: string },
            this.sandbox,
            this.permissions,
            reqId
          );

        case 'request_folder_access':
          return await executeRequestFolderAccess(
            args as { folder_path: string; access_type: AccessType; reason: string },
            this.sandbox,
            this.permissions,
            reqId
          );

        default:
          return {
            isError: true,
            content: [{ type: 'text', text: `Unknown tool requested by Claude: '${toolName}'` }],
          };
      }
    } catch (err) {
      if ((err as Error)?.message === 'REQUEST_CANCELLED') {
        return {
          isError: true,
          content: [{ type: 'text', text: `[Cancelled] Execution of tool '${toolName}' was cancelled due to timeout.` }],
        };
      }
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Local execution error executing tool '${toolName}': ${
              err instanceof Error ? err.message : String(err)
            }`,
          },
        ],
      };
    }
  }
}
