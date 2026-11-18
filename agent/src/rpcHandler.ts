import { SandboxManager } from './security/sandbox.js';
import { PermissionEngine } from './security/permissions.js';
import { JsonRpcRequest, ToolResult, AccessType } from './types.js';
import { executeListTree } from './tools/listTree.js';
import { executeReadFile } from './tools/readFile.js';
import { executeWriteFile } from './tools/writeFile.js';
import { executePatchFile } from './tools/patchFile.js';
import { executeDeleteFile } from './tools/deleteFile.js';
import { executeRequestFolderAccess } from './tools/requestFolder.js';

export class RpcHandler {
  private sandbox: SandboxManager;
  private permissions: PermissionEngine;

  constructor(sandbox: SandboxManager, permissions: PermissionEngine) {
    this.sandbox = sandbox;
    this.permissions = permissions;
  }

  public async handleRequest(request: JsonRpcRequest): Promise<ToolResult> {
    const toolName = request.params?.name;
    const args = (request.params?.arguments || {}) as Record<string, unknown>;

    try {
      switch (toolName) {
        case 'list_tree':
          return await executeListTree(
            args as { dir_path?: string; max_depth?: number },
            this.sandbox
          );

        case 'read_file':
          return await executeReadFile(
            args as { file_path: string; start_line?: number; end_line?: number },
            this.sandbox,
            this.permissions
          );

        case 'write_file':
          return await executeWriteFile(
            args as { file_path: string; content: string },
            this.sandbox,
            this.permissions
          );

        case 'patch_file':
          return await executePatchFile(
            args as { file_path: string; target_text: string; replacement_text: string },
            this.sandbox,
            this.permissions
          );

        case 'delete_file':
          return await executeDeleteFile(
            args as { file_path: string },
            this.sandbox,
            this.permissions
          );

        case 'request_folder_access':
          return await executeRequestFolderAccess(
            args as { folder_path: string; access_type: AccessType; reason: string },
            this.sandbox,
            this.permissions
          );

        default:
          return {
            isError: true,
            content: [{ type: 'text', text: `Unknown tool requested by Claude: '${toolName}'` }],
          };
      }
    } catch (err) {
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
