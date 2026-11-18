import fs from 'node:fs';
import path from 'node:path';
import { SandboxManager } from '../security/sandbox.js';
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
  sandbox: SandboxManager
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
      const connector = isLast ? '└── ' : '├── ';
      const subPrefix = isLast ? '    ' : '│   ';

      lines.push(`${prefix}${connector}${node.name}${node.isDirectory ? '/' : ''}`);
      if (node.children && node.children.length > 0) {
        lines.push(...renderTextTree(node.children, prefix + subPrefix));
      }
    });
    return lines;
  };

  const rootNodes = buildTree(canonicalPath, 1);
  const displayRoot = sandbox.getRelativeDisplayPath(canonicalPath);
  const treeOutput = [`${displayRoot}/`, ...renderTextTree(rootNodes)].join('\n');

  return {
    isError: false,
    content: [{ type: 'text', text: treeOutput }],
  };
}
