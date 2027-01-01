#!/usr/bin/env node

import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import chalk from 'chalk';
import { parseCliArgs } from './config.js';
import { generateSessionKey, isValidSessionKey } from './keygen.js';
import { SandboxManager } from './security/sandbox.js';
import { PermissionEngine } from './security/permissions.js';
import { undoManager } from './security/undo.js';
import { RpcHandler } from './rpcHandler.js';
import { TunnelClient } from './client.js';
import { OpenCodeV2Backend } from './opencode/backend/v2.js';
import { loadOpenCodeConfig, validateOpenCodeConfig, type OpenCodeConfig } from './opencode/config.js';
import { OpenCodeServerManager } from './opencode/server-manager.js';
import { OpenCodeSessionTools } from './opencode/session-tools.js';
import { DockerWorker } from './opencode/docker-worker.js';
import { reviewAndApply } from './opencode/review.js';
import { SessionStore } from './opencode/session-store.js';
import { resolveWorkspace } from './opencode/workspace-guard.js';
import { tuiApp } from './tui/app.js';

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

  if (tuiApp.isActive()) {
    const choice = await tuiApp.askButtons(
      'An OpenCode server (opencode serve) is already running on your system. Choose an action:',
      [
        { label: '1. Kill Existing & Open New', value: '1', shortcut: '1', tone: 'danger' },
        { label: '2. Use Existing Server Token', value: '2', shortcut: '2', tone: 'primary' },
      ],
    );
    if (choice === '1') {
      await openCode.killExistingServer(existing);
      console.log(chalk.green('Killed existing OpenCode server. Starting a new LocalWriteAgent-owned server...'));
      await openCode.health();
      return;
    }
    const targetUrl = existing.url ?? (await tuiApp.askText('Enter OpenCode server URL (default http://127.0.0.1:4096):') || 'http://127.0.0.1:4096');
    while (true) {
      const token = await tuiApp.askText('Please enter the opencode token of the currently running opencode server:', true);
      if (token && await openCode.useExternalServer(targetUrl, token)) {
        console.log(chalk.green(`Connected to existing OpenCode server at ${targetUrl}.`));
        return;
      }
      console.log(chalk.red('Invalid OpenCode token or server unreachable. Please try again.'));
    }
  }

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

async function pickOpenCodeModel(openCode: OpenCodeServerManager, config: OpenCodeConfig): Promise<{
  provider: string | null;
  model: string | null;
  display: string;
}> {
  let discovered: Array<{ provider: string; model: string }> = [];
  let defaultPair: { provider: string; model: string } | null = null;
  try {
    tuiApp.pushLog(chalk.dim('Checking available OpenCode models...'));
    const conn = await openCode.ownedConnection();
    if (conn) {
      const backend = new OpenCodeV2Backend(conn.url, conn.password);
      const res = await backend.listModels();
      discovered = res.models;
      defaultPair = res.default;
    }
  } catch {
    // Fall back to default/custom prompt
  }

  const buttons = [
    ...(defaultPair ? [{
      label: `Default: ${defaultPair.provider}/${defaultPair.model}`,
      value: `${defaultPair.provider}/${defaultPair.model}`,
      tone: 'primary' as const,
    }] : []),
    ...discovered
      .filter((m) => !defaultPair || m.provider !== defaultPair.provider || m.model !== defaultPair.model)
      .slice(0, 6)
      .map((m) => ({
        label: `${m.provider}/${m.model}`,
        value: `${m.provider}/${m.model}`,
        tone: 'neutral' as const,
      })),
    { label: 'Enter Custom Model...', value: '__custom__', tone: 'neutral' as const },
  ];

  let picked = '';
  if (buttons.length > 1) {
    picked = await tuiApp.askButtons('Select which OpenCode model to use:', buttons);
  } else {
    picked = '__custom__';
  }

  if (picked === '__custom__') {
    const custom = await tuiApp.askText('Enter OpenCode model as provider/model (e.g. opencode/deepseek-v4.1-flash-free, Enter for default):');
    picked = custom.trim();
  }

  if (!picked) {
    const p = config.defaultProvider;
    const m = config.defaultModel;
    return { provider: p, model: m, display: p && m ? `${p}/${m}` : (defaultPair ? `${defaultPair.provider}/${defaultPair.model}` : 'Default') };
  }
  const slash = picked.indexOf('/');
  if (slash > 0 && slash < picked.length - 1) {
    const provider = picked.slice(0, slash);
    const model = picked.slice(slash + 1);
    return { provider, model, display: `${provider}/${model}` };
  }
  return { provider: null, model: null, display: picked };
}

async function main(): Promise<void> {
  const options = parseCliArgs();
  undoManager.setMaxEntries(options.maxUndo);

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
  const permissions = new PermissionEngine(sandbox, options.autoApprove, options.trackedOnly);
  const isInteractiveTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  let openCode: OpenCodeServerManager | undefined;
  let openCodeSessions: OpenCodeSessionTools | undefined;
  let opencodeToken: string | undefined;
  let loadedConfig: OpenCodeConfig | undefined;

  if (isInteractiveTty) {
    tuiApp.start();
    await tuiApp.playIntroAndLoad(async () => {
      try {
        loadedConfig = loadOpenCodeConfig();
      } catch {
        loadedConfig = undefined;
      }
    }, 2000);

    tuiApp.setStatus({
      version: '3.2.0',
      sessionKey,
      workingDir: sandbox.getCanonicalCwd(),
      autoApprove: options.autoApprove,
      relayUrl: options.relay,
      relayConnected: false,
      opencodeEnabled: false,
    });

    const wantOpenCode = await tuiApp.askButtons(
      'Start OpenCode integration for delegated multi-file tasks?',
      [
        { label: 'Yes (Start OpenCode)', value: 'yes', shortcut: 'y', tone: 'primary' },
        { label: 'No (File Tools Only)', value: 'no', shortcut: 'n', tone: 'neutral' },
      ],
    );

    if (wantOpenCode === 'yes') {
      try {
        const base = loadedConfig ?? loadOpenCodeConfig();
        const cwd = sandbox.getCanonicalCwd();
        const dirs = base.allowedDirectories.includes(cwd)
          ? base.allowedDirectories
          : [...base.allowedDirectories, cwd];
        const effective = validateOpenCodeConfig({
          ...base,
          enabled: true,
          dockerTasks: base.dockerTasks ?? false,
          allowedDirectories: dirs,
        });
        const envToken = process.env.LOCALWRITEAGENT_OPENCODE_TOKEN;
        opencodeToken = envToken && /^[A-Za-z0-9_-]{43,128}$/.test(envToken)
          ? envToken
          : randomBytes(36).toString('base64url');
        openCode = new OpenCodeServerManager(effective);
        await resolveExistingOpenCodeServer(openCode);
        const chosenModel = await pickOpenCodeModel(openCode, effective);
        const finalConfig = validateOpenCodeConfig({
          ...effective,
          defaultProvider: chosenModel.provider ?? effective.defaultProvider,
          defaultModel: chosenModel.model ?? effective.defaultModel,
        });
        openCodeSessions = new OpenCodeSessionTools(finalConfig, openCode, sessionKey, opencodeToken);
        tuiApp.setStatus({
          opencodeEnabled: true,
          opencodeToken,
          opencodeModel: chosenModel.display,
          opencodeStatus: 'Ready',
        });
      } catch (error) {
        console.error(chalk.yellow(`OpenCode disabled: ${(error as Error).message}`));
      }
    }
  } else {
    try {
      const config = loadOpenCodeConfig();
      if (config.enabled) {
        openCode = new OpenCodeServerManager(config);
        openCodeSessions = new OpenCodeSessionTools(config, openCode, sessionKey);
      }
    } catch (error) {
      console.error(chalk.yellow(`OpenCode disabled: ${(error as Error).message}`));
    }
    printBanner(process.stdout.isTTY ? sessionKey : '[hidden]', sandbox.getCanonicalCwd(), options.autoApprove, options.relay);
  }

  const rpcHandler = new RpcHandler(sandbox, permissions, openCode, openCodeSessions);

  // Initialize and connect tunnel
  const client = new TunnelClient({
    relayUrl: options.relay,
    sessionKey,
    rpcHandler,
  });

  client.connect();

  if (isInteractiveTty) {
    tuiApp.onHotReset((target) => {
      void (async () => {
        if (target === 'lwa') {
          const confirm = await tuiApp.askButtons(
            '⚠ EMERGENCY KEY RESET: Only use this if your LocalWriteAgent-MCP key was compromised. This immediately invalidates the old key (your write/activity history is preserved), and you must give the new key to Claude. Confirm?',
            [
              { label: 'Confirm Reset LWA Key (y)', value: 'y', shortcut: 'y', tone: 'danger' },
              { label: 'Cancel (n)', value: 'n', shortcut: 'n', tone: 'neutral' },
            ],
          );
          if (confirm === 'y') {
            const newKey = generateSessionKey();
            sessionKey = newKey;
            client.rotateSessionKey(newKey);
            console.log(chalk.bold.yellow(`\n🔒 LocalWriteAgent-MCP Session Key hot-reset! Old key invalidated immediately. New key: ${newKey} (give this to Claude).`));
          }
        } else if (target === 'opencode' && openCodeSessions) {
          const confirm = await tuiApp.askButtons(
            '⚠ EMERGENCY TOKEN RESET: Only use this if your OpenCode token was compromised. This immediately invalidates the old token (your write/session history is preserved), and you must give the new token to Claude. Confirm?',
            [
              { label: 'Confirm Reset OpenCode Token (y)', value: 'y', shortcut: 'y', tone: 'danger' },
              { label: 'Cancel (n)', value: 'n', shortcut: 'n', tone: 'neutral' },
            ],
          );
          if (confirm === 'y') {
            const newToken = randomBytes(36).toString('base64url');
            opencodeToken = newToken;
            openCodeSessions.rotateToken(newToken);
            tuiApp.setStatus({ opencodeToken: newToken });
            console.log(chalk.bold.yellow('\n🔒 OpenCode Token hot-reset! Old token invalidated immediately. Copy the new token from the header for Claude.'));
          }
        }
      })();
    });
  }

  // Clean shutdown
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    tuiApp.stop();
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
