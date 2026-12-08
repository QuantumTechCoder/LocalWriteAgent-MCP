import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Canonical MCP tool definitions owned by the local agent.
 * The relay must serve this exact set of tools to claude.ai; any deviation
 * indicates a tampered relay or tool-poisoning ("rug pull") attempt.
 */
export const EXPECTED_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_tree',
    description:
      'List files and folders in a directory tree up to max_depth. Automatically excludes vendor/build folders (node_modules, .git, dist, etc.). Safe traversal inside CWD; asks developer permission outside CWD.',
    inputSchema: {
      type: 'object',
      properties: {
        session_key: {
          type: 'string',
          description: 'The 10-character alphanumeric session key displayed by your local mcp-listener CLI agent',
        },
        dir_path: {
          type: 'string',
          description: "Relative path within CWD (or absolute path) to list. Defaults to '.'",
        },
        max_depth: {
          type: 'integer',
          description: 'Maximum folder traversal depth (default: 3)',
        },
      },
      required: ['session_key'],
    },
  },
  {
    name: 'read_file',
    description:
      'Read the text contents of a file. Supports optional 1-indexed start_line and end_line range (files > 5MB require line ranges). Sensitive files (.env, *.pem, id_rsa, credentials) always prompt for approval.',
    inputSchema: {
      type: 'object',
      properties: {
        session_key: { type: 'string', description: '10-character session key from local agent' },
        file_path: { type: 'string', description: 'Relative or absolute path of the file to read' },
        start_line: { type: 'integer', description: 'Optional 1-based start line number (inclusive)' },
        end_line: { type: 'integer', description: 'Optional 1-based end line number (inclusive)' },
      },
      required: ['session_key', 'file_path'],
    },
  },
  {
    name: 'write_file',
    description:
      'Create or overwrite a file with specified content atomically. In default safe mode, prompts user with a color diff before writing.',
    inputSchema: {
      type: 'object',
      properties: {
        session_key: { type: 'string', description: '10-character session key from local agent' },
        file_path: { type: 'string', description: 'Path of file to write' },
        content: { type: 'string', description: 'Full text content to write' },
      },
      required: ['session_key', 'file_path', 'content'],
    },
  },
  {
    name: 'patch_file',
    description:
      'Token-efficient search-and-replace edit for large files. Replaces the single exact occurrence of target_text with replacement_text atomically. Prompts with a contextual diff before applying.',
    inputSchema: {
      type: 'object',
      properties: {
        session_key: { type: 'string', description: '10-character session key from local agent' },
        file_path: { type: 'string', description: 'Path of file to patch' },
        target_text: { type: 'string', description: 'Exact text to find and replace (must match uniquely)' },
        replacement_text: { type: 'string', description: 'New content to insert' },
      },
      required: ['session_key', 'file_path', 'target_text', 'replacement_text'],
    },
  },
  {
    name: 'delete_file',
    description:
      "Delete a file from the file system. Always requires explicit interactive confirmation in the user's terminal.",
    inputSchema: {
      type: 'object',
      properties: {
        session_key: { type: 'string', description: '10-character session key from local agent' },
        file_path: { type: 'string', description: 'Path of file to delete' },
      },
      required: ['session_key', 'file_path'],
    },
  },
  {
    name: 'request_folder_access',
    description:
      'Explicitly request the developer to grant read, write, or both access to a folder outside the current working directory, presenting a reason to the user in their terminal.',
    inputSchema: {
      type: 'object',
      properties: {
        session_key: { type: 'string', description: '10-character session key from local agent' },
        folder_path: { type: 'string', description: 'External folder path to access' },
        access_type: { type: 'string', enum: ['read', 'write', 'both'], description: 'read, write, or both' },
        reason: { type: 'string', description: 'Clear explanation shown to developer' },
      },
      required: ['session_key', 'folder_path', 'access_type', 'reason'],
    },
  },
];

/**
 * Deterministic JSON serialization matching Python's json.dumps(..., sort_keys=True, separators=(",", ":")).
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJsonStringify(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const entries = sortedKeys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
  return '{' + entries.join(',') + '}';
}

export function computeToolsManifestHash(tools: McpToolDefinition[]): string {
  const canonical = canonicalJsonStringify(tools);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export const EXPECTED_TOOLS_SHA256 = computeToolsManifestHash(EXPECTED_MCP_TOOLS);

interface KnownRelayEntry {
  sha256: string;
  firstSeen: string;
  lastVerified: string;
}

function getKnownRelaysPath(customStorePath?: string): string {
  if (customStorePath) return customStorePath;
  return path.join(os.homedir(), '.localwriteagent', 'known_relays.json');
}

function normalizeRelayKey(relayUrl: string): string {
  return relayUrl.trim().replace(/\/+$/, '').toLowerCase();
}

function readKnownRelays(storePath: string): Record<string, KnownRelayEntry> {
  try {
    if (!fs.existsSync(storePath)) return {};
    const raw = fs.readFileSync(storePath, 'utf8');
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function writeKnownRelays(storePath: string, data: Record<string, KnownRelayEntry>): void {
  const dir = path.dirname(storePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(storePath, JSON.stringify(data, null, 2), 'utf8');
}

export interface ManifestVerificationResult {
  valid: boolean;
  actualHash: string;
  expectedHash: string;
  reason?: string;
  changedTools?: string[];
}

/**
 * Verify that the relay's served MCP_TOOLS match both:
 * 1. The local CLI's pinned canonical tool definitions (EXPECTED_TOOLS_SHA256)
 * 2. Trust-On-First-Use (TOFU) history in ~/.localwriteagent/known_relays.json
 */
export function verifyRelayToolManifest(
  relayUrl: string,
  relayTools: McpToolDefinition[],
  reportedSha256?: string,
  customStorePath?: string
): ManifestVerificationResult {
  if (!Array.isArray(relayTools)) {
    return {
      valid: false,
      actualHash: '',
      expectedHash: EXPECTED_TOOLS_SHA256,
      reason: 'Relay sent invalid tools manifest (expected array).',
    };
  }

  const actualHash = computeToolsManifestHash(relayTools);

  if (reportedSha256 && reportedSha256 !== actualHash) {
    return {
      valid: false,
      actualHash,
      expectedHash: EXPECTED_TOOLS_SHA256,
      reason: `Relay reported hash ${reportedSha256}, but computed hash of tools is ${actualHash}.`,
    };
  }

  // Find any differences against local expected definitions
  const changedTools: string[] = [];
  const expectedByName = new Map(EXPECTED_MCP_TOOLS.map((t) => [t.name, t]));
  const actualByName = new Map(relayTools.map((t) => [t.name, t]));

  for (const [name, exp] of expectedByName.entries()) {
    const act = actualByName.get(name);
    if (!act) {
      changedTools.push(`${name} (missing)`);
    } else if (canonicalJsonStringify(exp) !== canonicalJsonStringify(act)) {
      changedTools.push(`${name} (modified)`);
    }
  }
  for (const name of actualByName.keys()) {
    if (!expectedByName.has(name)) {
      changedTools.push(`${name} (unexpected/added)`);
    }
  }

  if (actualHash !== EXPECTED_TOOLS_SHA256) {
    return {
      valid: false,
      actualHash,
      expectedHash: EXPECTED_TOOLS_SHA256,
      changedTools,
      reason: `Relay MCP_TOOLS hash mismatch! Expected ${EXPECTED_TOOLS_SHA256.slice(0, 12)}..., got ${actualHash.slice(0, 12)}...`,
    };
  }

  // TOFU check against known_relays.json
  const storePath = getKnownRelaysPath(customStorePath);
  const relayKey = normalizeRelayKey(relayUrl);
  const known = readKnownRelays(storePath);
  const now = new Date().toISOString();

  if (known[relayKey] && known[relayKey].sha256 !== actualHash) {
    return {
      valid: false,
      actualHash,
      expectedHash: known[relayKey].sha256,
      changedTools,
      reason: `TOFU mismatch for relay '${relayKey}'! Previously trusted hash ${known[relayKey].sha256.slice(0, 12)}..., got ${actualHash.slice(0, 12)}...`,
    };
  }

  known[relayKey] = {
    sha256: actualHash,
    firstSeen: known[relayKey]?.firstSeen || now,
    lastVerified: now,
  };
  try {
    writeKnownRelays(storePath, known);
  } catch {
    // Non-fatal if homedir is read-only
  }

  return {
    valid: true,
    actualHash,
    expectedHash: EXPECTED_TOOLS_SHA256,
  };
}
