import { program } from 'commander';
import path from 'node:path';
import { CliOptions } from './types.js';

export function parseCliArgs(): CliOptions {
  program
    .name('mcp-listener')
    .description('Local CLI listener for LocalWriteAgent-MCP with strict sandboxing and interactive diff filtering')
    .version('1.0.0')
    .option('-d, --dir <path>', 'Base working directory to allow local file access', process.cwd())
    .option('-f, --filter', 'Enable Edit Filter Mode (prompts with color diff before write/patch/delete)', false)
    .option('-r, --relay <url>', 'WebSocket relay URL', process.env.RELAY_URL || 'wss://quantumtechcoder-claudelocalwrite-mcp.hf.space')
    .option('-k, --key <key>', 'Specify an existing 10-character session key instead of generating one')
    .parse(process.argv);

  const opts = program.opts();

  return {
    dir: path.resolve(opts.dir),
    filter: Boolean(opts.filter),
    relay: String(opts.relay),
    key: opts.key ? String(opts.key).toUpperCase() : undefined,
  };
}
