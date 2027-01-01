import fs from 'node:fs';
import { SandboxManager } from '../security/sandbox.js';
import { PermissionEngine } from '../security/permissions.js';
import { VisualDiff } from '../diff/visualDiff.js';
import { undoManager } from '../security/undo.js';
import { ToolResult } from '../types.js';

export async function executeDeleteFile(
  args: { file_path: string },
  sandbox: SandboxManager,
  permissions: PermissionEngine,
  requestId?: string | number
): Promise<ToolResult> {
  const { file_path } = args;

  if (!file_path) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Error: file_path argument is required' }],
    };
  }

  const canonicalPath = sandbox.resolveCanonicalPath(file_path);
  const relativeDisplay = sandbox.getRelativeDisplayPath(canonicalPath);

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
      content: [{ type: 'text', text: `Path is a directory, not a file: ${file_path}. delete_file only operates on files.` }],
    };
  }

  let lineCount = 0;
  try {
    const content = fs.readFileSync(canonicalPath, 'utf8');
    lineCount = content.split(/\r?\n/).length;
  } catch {
    // ignore read error for stats
  }

  // Permission check with delete warning (ALWAYS requires confirmation)
  const permCheck = await permissions.checkWritePermission(
    canonicalPath,
    'delete',
    () => {
      VisualDiff.renderDeletePreview(relativeDisplay, { size: stat.size, lines: lineCount });
    },
    requestId
  );

  if (!permCheck.allowed) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[Permission Denied] ${permCheck.reason || 'Deletion was rejected by developer.'}` }],
    };
  }

  try {
    const beforeBuf = undoManager.captureBefore(canonicalPath);
    fs.unlinkSync(canonicalPath);
    undoManager.record(canonicalPath, beforeBuf);
    return {
      isError: false,
      content: [{ type: 'text', text: `Successfully deleted file '${relativeDisplay}'.` }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Failed to delete file: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }
}
