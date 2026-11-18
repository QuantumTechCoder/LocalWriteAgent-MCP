import fs from 'node:fs';
import path from 'node:path';
import { SandboxManager } from '../security/sandbox.js';
import { PermissionEngine } from '../security/permissions.js';
import { VisualDiff } from '../diff/visualDiff.js';
import { ToolResult } from '../types.js';

export async function executeWriteFile(
  args: { file_path: string; content: string },
  sandbox: SandboxManager,
  permissions: PermissionEngine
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
  const permCheck = await permissions.checkWritePermission(canonicalPath, 'write', () => {
    VisualDiff.renderTextDiff(relativeDisplay, oldContent, content);
  });

  if (!permCheck.allowed) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[Permission Denied] ${permCheck.reason || 'Write was rejected by developer.'}` }],
    };
  }

  try {
    const parentDir = path.dirname(canonicalPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }

    fs.writeFileSync(canonicalPath, content, 'utf8');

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
    return {
      isError: true,
      content: [{ type: 'text', text: `Failed to write file: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }
}
