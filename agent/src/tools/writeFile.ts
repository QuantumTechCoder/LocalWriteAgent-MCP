import fs from 'node:fs';
import path from 'node:path';
import { SandboxManager } from '../security/sandbox.js';
import { PermissionEngine } from '../security/permissions.js';
import { VisualDiff } from '../diff/visualDiff.js';
import { undoManager } from '../security/undo.js';
import { ToolResult } from '../types.js';

export async function executeWriteFile(
  args: { file_path: string; content: string },
  sandbox: SandboxManager,
  permissions: PermissionEngine,
  requestId?: string | number
): Promise<ToolResult> {
  const { file_path, content } = args;

  if (!file_path) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Error: file_path argument is required' }],
    };
  }

  if (typeof content !== 'string') {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Error: content argument must be a string' }],
    };
  }

  const canonicalPath = sandbox.resolveCanonicalPath(file_path);
  const relativeDisplay = sandbox.getRelativeDisplayPath(canonicalPath);

  // Check if target is an existing directory
  if (fs.existsSync(canonicalPath) && fs.statSync(canonicalPath).isDirectory()) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Cannot write: target path is an existing directory (${file_path})` }],
    };
  }

  const fileExists = fs.existsSync(canonicalPath);
  const oldContent = fileExists ? fs.readFileSync(canonicalPath, 'utf8') : '';

  // Permission check with diff rendering
  const permCheck = await permissions.checkWritePermission(
    canonicalPath,
    'write',
    () => {
      VisualDiff.renderTextDiff(relativeDisplay, oldContent, content);
    },
    requestId
  );

  if (!permCheck.allowed) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[Permission Denied] ${permCheck.reason || 'Write was rejected by developer.'}` }],
    };
  }

  // Atomic file write using temporary file (M7)
  const parentDir = path.dirname(canonicalPath);
  const tmpSuffix = `.tmp.${Date.now()}.${Math.random().toString(36).substring(2, 8)}`;
  const tmpPath = `${canonicalPath}${tmpSuffix}`;

  try {
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }

    const beforeBuf = undoManager.captureBefore(canonicalPath);

    // Write to temp file first
    fs.writeFileSync(tmpPath, content, 'utf8');

    // Atomically rename temp file to target
    fs.renameSync(tmpPath, canonicalPath);

    undoManager.record(canonicalPath, beforeBuf);

    const bytesWritten = Buffer.byteLength(content, 'utf8');
    const lineCount = content.split(/\r?\n/).length;

    return {
      isError: false,
      content: [
        {
          type: 'text',
          text: `Successfully ${fileExists ? 'updated' : 'created'} file '${relativeDisplay}' (${bytesWritten} bytes, ${lineCount} lines).`,
        },
      ],
    };
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
    return {
      isError: true,
      content: [{ type: 'text', text: `Failed to write file: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }
}
