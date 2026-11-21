import fs from 'node:fs';
import path from 'node:path';
import { SandboxManager } from '../security/sandbox.js';
import { PermissionEngine } from '../security/permissions.js';
import { ToolResult } from '../types.js';

const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.next',
  '.turbo',
  'venv',
  '.venv',
  'env',
  '__pycache__',
  '.idea',
  '.vscode',
  '.cache',
]);

interface TreeNode {
  name: string;
  isDirectory: boolean;
  children?: TreeNode[];
}

export async function executeListTree(
  args: { dir_path?: string; max_depth?: number },
  sandbox: SandboxManager,
  permissions: PermissionEngine,
  requestId?: string | number
): Promise<ToolResult> {
  const targetDir = args.dir_path ? args.dir_path : '.';
  const maxDepth = typeof args.max_depth === 'number' && args.max_depth > 0 ? args.max_depth : 3;

  const canonicalPath = sandbox.resolveCanonicalPath(targetDir);

  if (!fs.existsSync(canonicalPath)) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Directory not found: ${targetDir} (resolved to: ${canonicalPath})` }],
    };
  }

  const stat = fs.statSync(canonicalPath);
  if (!stat.isDirectory()) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Specified path is not a directory: ${targetDir}` }],
    };
  }

  // Permission check before listing tree (prevents arbitrary folder enumeration outside CWD)
  const permCheck = await permissions.checkReadPermission(canonicalPath, requestId);
  if (!permCheck.allowed) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `[Permission Denied] ${permCheck.reason || 'Directory traversal permission was denied by the developer.'}`,
        },
      ],
    };
  }

  const buildTree = (currentDir: string, currentDepth: number): TreeNode[] => {
    if (currentDepth > maxDepth) return [];

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const nodes: TreeNode[] = [];

    // Sort: directories first, then alphabetical
    entries.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      if (EXCLUDED_DIRS.has(entry.name)) {
        continue;
      }

      const fullSubPath = path.join(currentDir, entry.name);
      const isDir = entry.isDirectory();

      if (isDir) {
        nodes.push({
          name: entry.name,
          isDirectory: true,
          children: buildTree(fullSubPath, currentDepth + 1),
        });
      } else {
        nodes.push({
          name: entry.name,
          isDirectory: false,
        });
      }
    }

    return nodes;
  };

  const renderTextTree = (nodes: TreeNode[], prefix = ''): string[] => {
    const lines: string[] = [];
    nodes.forEach((node, idx) => {
      const isLast = idx === nodes.length - 1;
      const marker = isLast ? '└── ' : '├── ';
      const nextPrefix = prefix + (isLast ? '    ' : '│   ');

      if (node.isDirectory) {
        lines.push(`${prefix}${marker}${node.name}/`);
        if (node.children && node.children.length > 0) {
          lines.push(...renderTextTree(node.children, nextPrefix));
        }
      } else {
        lines.push(`${prefix}${marker}${node.name}`);
      }
    });
    return lines;
  };

  const treeData = buildTree(canonicalPath, 1);
  const relativeDisplay = sandbox.getRelativeDisplayPath(canonicalPath);
  const formattedLines = renderTextTree(treeData);

  const header = `📁 Directory tree for '${relativeDisplay}' (max depth: ${maxDepth}):\n`;
  const resultText = header + (formattedLines.length > 0 ? formattedLines.join('\n') : '(empty directory)');

  return {
    isError: false,
    content: [{ type: 'text', text: resultText }],
  };
}
