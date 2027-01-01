import { program } from 'commander';
import path from 'node:path';
import { CliOptions } from './types.js';

export function parseCliArgs(): CliOptions {
  program
    .name('localwriteagent')
    .description('Local CLI listener for LocalWriteAgent-MCP with strict sandboxing and interactive diff review')
    .version('3.2.0')
    .option('-d, --dir <path>', 'Base working directory to allow local file access', process.cwd())
    .option('-y, --yes', 'Auto-approve file writes and patches inside CWD without confirmation prompt (unrestricted mode)', false)
    .option('--unrestricted', 'Alias for --yes', false)
    .option('-f, --filter', 'Enable Edit Filter Mode (now enabled by default)', true)
    .option('--tracked-only', 'Block read/write/patch/delete access to Git-untracked files', false)
    .option('-r, --relay <url>', 'WebSocket relay URL', process.env.RELAY_URL || 'wss://quantumtechcoder-claudelocalwrite-mcp.hf.space')
    .option('-k, --key <key>', 'Specify an existing 10-character session key (must have at least 8 distinct characters)')
    .option('--opencode-review <session-id>', 'Review an isolated OpenCode session diff and confirm applying it locally')
    .option('--max-undo <n>', 'Maximum number of undo entries to keep in memory (0 to disable)', '50')
    .parse(process.argv);

  const opts = program.opts();
  const autoApprove = Boolean(opts.yes || opts.unrestricted);
  const parsedMaxUndo = Number.parseInt(String(opts.maxUndo), 10);
  const maxUndo = Number.isFinite(parsedMaxUndo) && parsedMaxUndo >= 0 ? parsedMaxUndo : 50;

  return {
    dir: path.resolve(opts.dir),
    autoApprove,
    filter: !autoApprove,
    trackedOnly: Boolean(opts.trackedOnly),
    relay: String(opts.relay),
    key: opts.key ? String(opts.key).toUpperCase() : undefined,
    opencodeReview: opts.opencodeReview,
    maxUndo,
  };
}
