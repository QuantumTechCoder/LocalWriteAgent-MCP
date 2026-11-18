import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { CONFIG } from './config.js';
import { rpcDispatcher } from './dispatcher.js';
import { rateLimiter } from './rateLimiter.js';
import { sessionRegistry } from './registry.js';

export function createMcpServer(clientIp?: string): McpServer {
  const server = new McpServer({
    name: 'LocalWriteAgent-MCP',
    version: '1.0.0',
  });

  const sessionKeySchema = z
    .string()
    .length(10)
    .regex(CONFIG.KEY_REGEX, 'Must be a 10-character uppercase alphanumeric session key')
    .describe('The 10-character alphanumeric session key displayed by your local mcp-listener CLI agent');

  // Helper to check session existence & rate limit invalid keys
  const validateSession = (sessionKey: string) => {
    if (clientIp && rateLimiter.isBlocked(clientIp)) {
      return {
        error: '[LocalWriteAgent Relay] Too many invalid session attempts. Your IP is temporarily rate-limited.',
      };
    }

    if (!sessionRegistry.has(sessionKey)) {
      if (clientIp) {
        const { blocked } = rateLimiter.recordFailedAttempt(clientIp);
        if (blocked) {
          return {
            error: `[LocalWriteAgent Relay] Session key '${sessionKey}' not found. Your IP has now been temporarily rate-limited.`,
          };
        }
      }
      return {
        error: `[LocalWriteAgent Relay] No active local agent connected with session key '${sessionKey}'. Ensure your local CLI listener is running with this key.`,
      };
    }

    if (clientIp) {
      rateLimiter.reset(clientIp);
    }
    return null;
  };

  // Tool 1: list_tree
  server.registerTool(
    'list_tree',
    {
      description: 'List files and folders in a directory tree up to max_depth. Automatically excludes vendor/build folders (node_modules, .git, dist, etc.). Works inside CWD and allows safe inspection outside CWD.',
      inputSchema: {
        session_key: sessionKeySchema,
        dir_path: z.string().optional().describe('Relative path within CWD (or absolute path) to list. Defaults to "."'),
        max_depth: z.number().int().min(1).max(10).optional().describe('Maximum folder traversal depth (default: 3)'),
      },
    },
    async ({ session_key, dir_path, max_depth }) => {
      const valError = validateSession(session_key);
      if (valError) {
        return { isError: true, content: [{ type: 'text', text: valError.error }] };
      }
      return rpcDispatcher.dispatchTool(session_key, 'list_tree', {
        session_key,
        dir_path: dir_path ?? '.',
        max_depth: max_depth ?? 3,
      });
    }
  );

  // Tool 2: read_file
  server.registerTool(
    'read_file',
    {
      description: 'Read the text contents of a file. Supports optional 1-indexed start_line and end_line range. Auto-approved inside CWD; prompts user for permission outside CWD. Sensitive files (.env, *.pem, id_rsa) always prompt for approval.',
      inputSchema: {
        session_key: sessionKeySchema,
        file_path: z.string().describe('Relative path within CWD (or absolute path) of the file to read'),
        start_line: z.number().int().min(1).optional().describe('Optional 1-based start line number (inclusive)'),
        end_line: z.number().int().min(1).optional().describe('Optional 1-based end line number (inclusive)'),
      },
    },
    async ({ session_key, file_path, start_line, end_line }) => {
      const valError = validateSession(session_key);
      if (valError) {
        return { isError: true, content: [{ type: 'text', text: valError.error }] };
      }
      return rpcDispatcher.dispatchTool(session_key, 'read_file', {
        session_key,
        file_path,
        start_line,
        end_line,
      });
    }
  );

  // Tool 3: write_file
  server.registerTool(
    'write_file',
    {
      description: 'Create or overwrite a file with specified content. Creates parent directories if needed. Inside CWD in default mode it auto-approves; in --filter mode prompts with a color diff before writing. Outside CWD requires user permission.',
      inputSchema: {
        session_key: sessionKeySchema,
        file_path: z.string().describe('Relative path within CWD (or absolute path) of the file to create or overwrite'),
        content: z.string().describe('Full text content to write to the file'),
      },
    },
    async ({ session_key, file_path, content }) => {
      const valError = validateSession(session_key);
      if (valError) {
        return { isError: true, content: [{ type: 'text', text: valError.error }] };
      }
      return rpcDispatcher.dispatchTool(session_key, 'write_file', {
        session_key,
        file_path,
        content,
      });
    }
  );

  // Tool 4: patch_file
  server.registerTool(
    'patch_file',
    {
      description: 'Token-efficient search-and-replace edit for large files. Replaces the single exact occurrence of target_text with replacement_text. In --filter mode, prompts with a contextual diff before applying.',
      inputSchema: {
        session_key: sessionKeySchema,
        file_path: z.string().describe('Relative path within CWD (or absolute path) of the file to patch'),
        target_text: z.string().describe('Exact character-for-character string to replace (must match uniquely in file)'),
        replacement_text: z.string().describe('New content to replace target_text with'),
      },
    },
    async ({ session_key, file_path, target_text, replacement_text }) => {
      const valError = validateSession(session_key);
      if (valError) {
        return { isError: true, content: [{ type: 'text', text: valError.error }] };
      }
      return rpcDispatcher.dispatchTool(session_key, 'patch_file', {
        session_key,
        file_path,
        target_text,
        replacement_text,
      });
    }
  );

  // Tool 5: delete_file
  server.registerTool(
    'delete_file',
    {
      description: 'Delete a file from the file system. In --filter mode prompts for confirmation before deletion. Outside CWD requires approved write permission.',
      inputSchema: {
        session_key: sessionKeySchema,
        file_path: z.string().describe('Relative path within CWD (or absolute path) of the file to delete'),
      },
    },
    async ({ session_key, file_path }) => {
      const valError = validateSession(session_key);
      if (valError) {
        return { isError: true, content: [{ type: 'text', text: valError.error }] };
      }
      return rpcDispatcher.dispatchTool(session_key, 'delete_file', {
        session_key,
        file_path,
      });
    }
  );

  // Tool 6: request_folder_access
  server.registerTool(
    'request_folder_access',
    {
      description: 'Explicitly request the developer to grant read, write, or both access to a folder outside the current working directory, presenting a reason to the user in their terminal.',
      inputSchema: {
        session_key: sessionKeySchema,
        folder_path: z.string().describe('Absolute or relative path of the external folder you need access to'),
        access_type: z.enum(['read', 'write', 'both']).describe('Type of access requested: "read", "write", or "both"'),
        reason: z.string().describe('Clear explanation shown to the developer explaining why this folder access is needed'),
      },
    },
    async ({ session_key, folder_path, access_type, reason }) => {
      const valError = validateSession(session_key);
      if (valError) {
        return { isError: true, content: [{ type: 'text', text: valError.error }] };
      }
      return rpcDispatcher.dispatchTool(session_key, 'request_folder_access', {
        session_key,
        folder_path,
        access_type,
        reason,
      });
    }
  );

  return server;
}
