#!/usr/bin/env node

import { createInterface } from 'node:readline/promises';
import chalk from 'chalk';
import { parseCliArgs } from './config.js';
import { generateSessionKey, isValidSessionKey } from './keygen.js';
import { SandboxManager } from './security/sandbox.js';
import { PermissionEngine } from './security/permissions.js';
import { RpcHandler } from './rpcHandler.js';
import { TunnelClient } from './client.js';
import { loadOpenCodeConfig } from './opencode/config.js';
import { OpenCodeServerManager } from './opencode/server-manager.js';
import { OpenCodeSessionTools } from './opencode/session-tools.js';
import { DockerWorker } from './opencode/docker-worker.js';
import { reviewAndApply } from './opencode/review.js';
import { SessionStore } from './opencode/session-store.js';
import { resolveWorkspace } from './opencode/workspace-guard.js';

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

async function resolveExistingOpenCodeServer(openCode: OpenCodeServerManager): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  const existing = await openCode.detectExistingServer();
  if (!existing) return;

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(chalk.yellow('\nIt was detected that an opencode server (opencode serve) is already running in your system, should LocalWriteAgent-MCP:'));
    console.log(chalk.white('1. Kill the existing server and open a new one'));
    console.log(chalk.white('2. You give the opencode token of currently running opencode server to LocalWriteAgent-MCP.'));
    let choice = '';
    while (choice !== '1' && choice !== '2') {
      choice = (await rl.question(chalk.cyan('Choose: '))).trim();
    }
    if (choice === '1') {
      await openCode.killExistingServer(existing);
      console.log(chalk.green('Killed existing OpenCode server. Starting a new LocalWriteAgent-owned server...'));
      await openCode.health();
      return;
    }
    const targetUrl = existing.url ?? ((await rl.question(chalk.cyan('OpenCode server URL [http://127.0.0.1:4096]: '))).trim() || 'http://127.0.0.1:4096');
    while (true) {
      const token = (await rl.question(chalk.cyan('Please enter the opencode token of the currently running opencode server: '))).trim();
      if (token && await openCode.useExternalServer(targetUrl, token)) {
        console.log(chalk.green(`Connected to existing OpenCode server at ${targetUrl}.`));
        return;
      }
      console.log(chalk.red('Invalid OpenCode token or server unreachable. Please try again.'));
    }
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const options = parseCliArgs();

  // Validate or generate session key
  let sessionKey = options.key;
  if (sessionKey) {
    if (!isValidSessionKey(sessionKey)) {
      console.error(
        chalk.red(
          `Invalid session key. Key must be 10 uppercase alphanumeric characters with at least 8 distinct characters.`
        )
      );
      process.exit(1);
    }
  } else {
    if (options.opencodeReview) throw new Error('Local OpenCode review requires the existing --key.');
    sessionKey = generateSessionKey();
  }

  if (options.opencodeReview) {
    const config = loadOpenCodeConfig();
    if (!config.enabled || !config.dockerTasks || !config.persistSessions) {
      throw new Error('Local review requires an enabled, persisted Docker session.');
    }
    const store = new SessionStore(config.dataDir, sessionKey, true);
    const session = await store.get(options.opencodeReview);
    if (!session || session.execution !== 'docker') throw new Error('OpenCode Docker session not found.');
    const directory = await resolveWorkspace(session.workingDir, config.allowedDirectories);
    if (directory !== session.workingDir) throw new Error('The bound workspace has changed.');
    const checkout = await new DockerWorker(config.dataDir, session.sessionId).checkout(directory);
    if (await reviewAndApply(checkout, config.dataDir, config.approvalTimeoutSec)) console.log('Applied the locally approved patch.');
    return;
  }

  // Initialize sandbox and permission engine (default: safe diff review; unrestricted only with --yes)
  const sandbox = new SandboxManager(options.dir);
  const permissions = new PermissionEngine(sandbox, options.autoApprove);
  let openCode: OpenCodeServerManager | undefined;
  let openCodeSessions: OpenCodeSessionTools | undefined;
  try {
    const config = loadOpenCodeConfig();
    if (config.enabled) {
      openCode = new OpenCodeServerManager(config);
      await resolveExistingOpenCodeServer(openCode);
      openCodeSessions = new OpenCodeSessionTools(config, openCode, sessionKey);
    }
  } catch (error) {
    console.error(chalk.yellow(`OpenCode disabled: ${(error as Error).message}`));
  }
  const rpcHandler = new RpcHandler(sandbox, permissions, openCode, openCodeSessions);

  // Print startup banner
  printBanner(process.stdout.isTTY ? sessionKey : '[hidden]', sandbox.getCanonicalCwd(), options.autoApprove, options.relay);

  // Initialize and connect tunnel
  const client = new TunnelClient({
    relayUrl: options.relay,
    sessionKey,
    rpcHandler,
  });

  client.connect();

  // Clean shutdown
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(chalk.dim('\nExiting LocalWriteAgent-MCP listener...'));
    client.close();
    await openCode?.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main().catch((error: Error) => {
  console.error(chalk.red(error.message));
  process.exitCode = 1;
});
