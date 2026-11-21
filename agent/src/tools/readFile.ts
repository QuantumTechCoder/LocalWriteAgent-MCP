import fs from 'node:fs';
import { SandboxManager } from '../security/sandbox.js';
import { PermissionEngine } from '../security/permissions.js';
import { ToolResult } from '../types.js';

const MAX_UNBOUNDED_READ_BYTES = 5 * 1024 * 1024; // 5 MB

export async function executeReadFile(
  args: { file_path: string; start_line?: number; end_line?: number },
  sandbox: SandboxManager,
  permissions: PermissionEngine,
  requestId?: string | number
): Promise<ToolResult> {
  const { file_path, start_line, end_line } = args;

  if (!file_path) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Error: file_path argument is required' }],
    };
  }

  const canonicalPath = sandbox.resolveCanonicalPath(file_path);

  if (!fs.existsSync(canonicalPath)) {
    return {
      isError: true,
      content: [{ type: 'text', text: `File not found: ${file_path} (resolved: ${canonicalPath})` }],
    };
  }

  const stat = fs.statSync(canonicalPath);
  if (stat.isDirectory()) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Path is a directory, not a file: ${file_path}. Use list_tree to browse directories.` }],
    };
  }

  // Size limit protection (M1)
  const isLineBounded = typeof start_line === 'number' || typeof end_line === 'number';
  if (!isLineBounded && stat.size > MAX_UNBOUNDED_READ_BYTES) {
    const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `File size (${sizeMb} MB) exceeds maximum allowed unbounded read size (5 MB). Please provide 'start_line' and 'end_line' parameters to read specific sections.`,
        },
      ],
    };
  }

  // Permission check
  const permCheck = await permissions.checkReadPermission(canonicalPath, requestId);
  if (!permCheck.allowed) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[Permission Denied] ${permCheck.reason || 'Read access was rejected by the developer.'}` }],
    };
  }

  let content: string;
  try {
    content = fs.readFileSync(canonicalPath, 'utf8');
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Failed to read file: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }

  // Handle line range slicing if specified (1-indexed)
  if (isLineBounded) {
    const lines = content.split(/\r?\n/);
    const totalLines = lines.length;

    const start = Math.max(1, start_line || 1);
    const end = Math.min(totalLines, end_line || totalLines);

    if (start > totalLines) {
      return {
        isError: true,
        content: [{ type: 'text', text: `start_line (${start}) exceeds total line count of file (${totalLines}).` }],
      };
    }

    const sliced = lines.slice(start - 1, end).join('\n');
    return {
      isError: false,
      content: [
        {
          type: 'text',
          text: `[Lines ${start}-${end} of ${totalLines}]:\n${sliced}`,
        },
      ],
    };
  }

  return {
    isError: false,
    content: [{ type: 'text', text: content }],
  };
}
