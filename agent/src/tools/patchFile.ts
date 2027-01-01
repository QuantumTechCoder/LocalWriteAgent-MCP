import fs from 'node:fs';
import { SandboxManager } from '../security/sandbox.js';
import { PermissionEngine } from '../security/permissions.js';
import { VisualDiff } from '../diff/visualDiff.js';
import { undoManager } from '../security/undo.js';
import { ToolResult } from '../types.js';

export async function executePatchFile(
  args: { file_path: string; target_text: string; replacement_text: string },
  sandbox: SandboxManager,
  permissions: PermissionEngine,
  requestId?: string | number
): Promise<ToolResult> {
  const { file_path, target_text, replacement_text } = args;

  if (!file_path || target_text === undefined || replacement_text === undefined) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Error: file_path, target_text, and replacement_text are all required' }],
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
      content: [{ type: 'text', text: `Path is a directory, not a file: ${file_path}` }],
    };
  }

  let originalContent: string;
  try {
    originalContent = fs.readFileSync(canonicalPath, 'utf8');
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Failed to read file: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }

  // Count occurrences of target_text
  const firstIndex = originalContent.indexOf(target_text);
  if (firstIndex === -1) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Target text was not found in '${relativeDisplay}'. Please re-check the exact text, whitespace, and indentation.`,
        },
      ],
    };
  }

  const secondIndex = originalContent.indexOf(target_text, firstIndex + target_text.length);
  if (secondIndex !== -1) {
    // Count total occurrences
    let count = 2;
    let pos = secondIndex + target_text.length;
    while ((pos = originalContent.indexOf(target_text, pos)) !== -1) {
      count++;
      pos += target_text.length;
    }

    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Target text occurs ${count} times in '${relativeDisplay}'. Please include more surrounding context lines to make the target text unique.`,
        },
      ],
    };
  }

  // Construct patched content
  const patchedContent =
    originalContent.substring(0, firstIndex) +
    replacement_text +
    originalContent.substring(firstIndex + target_text.length);

  // Permission check with diff rendering
  const permCheck = await permissions.checkWritePermission(
    canonicalPath,
    'patch',
    () => {
      VisualDiff.renderPatchDiff(relativeDisplay, target_text, replacement_text, originalContent);
    },
    requestId
  );

  if (!permCheck.allowed) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[Permission Denied] ${permCheck.reason || 'Patch was rejected by developer.'}` }],
    };
  }

  // Atomic file write using temporary file (M7)
  const tmpSuffix = `.tmp.${Date.now()}.${Math.random().toString(36).substring(2, 8)}`;
  const tmpPath = `${canonicalPath}${tmpSuffix}`;

  try {
    const beforeBuf = undoManager.captureBefore(canonicalPath);
    fs.writeFileSync(tmpPath, patchedContent, 'utf8');
    fs.renameSync(tmpPath, canonicalPath);
    undoManager.record(canonicalPath, beforeBuf);

    return {
      isError: false,
      content: [
        {
          type: 'text',
          text: `Successfully patched '${relativeDisplay}'. Replaced 1 exact match (${target_text.length} chars -> ${replacement_text.length} chars).`,
        },
      ],
    };
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
    return {
      isError: true,
      content: [{ type: 'text', text: `Failed to write patched file: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }
}
