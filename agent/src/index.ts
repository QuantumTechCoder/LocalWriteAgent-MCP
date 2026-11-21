#!/usr/bin/env node

import chalk from 'chalk';
import { parseCliArgs } from './config.js';
import { generateSessionKey, isValidSessionKey } from './keygen.js';
import { SandboxManager } from './security/sandbox.js';
import { PermissionEngine } from './security/permissions.js';
import { RpcHandler } from './rpcHandler.js';
import { TunnelClient } from './client.js';

function printBanner(sessionKey: string, dir: string, autoApprove: boolean, relayUrl: string): void {
  const line = '═'.repeat(66);
  const modeBadge = autoApprove
    ? chalk.bold.red('UNRESTRICTED (--yes: Auto-approve CWD writes/patches)')
    : chalk.bold.green('SAFE EDIT REVIEW (Default: Diff review required)');

  console.log(chalk.cyan(`\n╔${line}╗`));
  console.log(chalk.cyan(`║ `) + chalk.bold.white(' LocalWriteAgent-MCP Local Listener ') + ' '.repeat(32) + chalk.cyan(`║`));
  console.log(chalk.cyan(`╠${line}╣`));
  console.log(chalk.cyan(`║ `) + chalk.bold('Session Key:   ') + chalk.bold.green(sessionKey) + ' '.repeat(51 - sessionKey.length) + chalk.cyan(`║`));
  console.log(chalk.cyan(`║ `) + chalk.bold('Working Dir:   ') + chalk.white(dir.length > 49 ? '...' + dir.slice(-46) : dir) + ' '.repeat(Math.max(0, 51 - (dir.length > 49 ? 49 : dir.length))) + chalk.cyan(`║`));
  console.log(chalk.cyan(`║ `) + chalk.bold('Security Mode: ') + modeBadge + ' '.repeat(Math.max(0, 51 - (autoApprove ? 46 : 41))) + chalk.cyan(`║`));
  console.log(chalk.cyan(`║ `) + chalk.bold('Relay Server:  ') + chalk.dim(relayUrl.length > 49 ? relayUrl.slice(0, 46) + '...' : relayUrl) + ' '.repeat(Math.max(0, 51 - (relayUrl.length > 49 ? 49 : relayUrl.length))) + chalk.cyan(`║`));
  console.log(chalk.cyan(`╠${line}╣`));
  console.log(chalk.cyan(`║ `) + chalk.dim('1. Add your Remote MCP URL to Claude: https://<relay>/mcp        ') + chalk.cyan(`║`));
  console.log(chalk.cyan(`║ `) + chalk.yellow(`2. Tell Claude: "Use session key ${sessionKey}"                      `) + chalk.cyan(`║`));
  console.log(chalk.cyan(`╚${line}╝\n`));
}

function main(): void {
  const options = parseCliArgs();

  // Validate or generate session key
  let sessionKey = options.key;
  if (sessionKey) {
    if (!isValidSessionKey(sessionKey)) {
      console.error(
        chalk.red(
          `Invalid session key '${sessionKey}'. Key must be 10 uppercase alphanumeric characters with at least 8 distinct characters.`
        )
      );
      process.exit(1);
    }
  } else {
    sessionKey = generateSessionKey();
  }

  // Initialize sandbox and permission engine (default: safe diff review; unrestricted only with --yes)
  const sandbox = new SandboxManager(options.dir);
  const permissions = new PermissionEngine(sandbox, options.autoApprove);
  const rpcHandler = new RpcHandler(sandbox, permissions);

  // Print startup banner
  printBanner(sessionKey, sandbox.getCanonicalCwd(), options.autoApprove, options.relay);

  // Initialize and connect tunnel
  const client = new TunnelClient({
    relayUrl: options.relay,
    sessionKey,
    rpcHandler,
  });

  client.connect();

  // Clean shutdown
  const shutdown = () => {
    console.log(chalk.dim('\nExiting LocalWriteAgent-MCP listener...'));
    client.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
