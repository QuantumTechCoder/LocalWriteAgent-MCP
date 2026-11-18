import path from 'node:path';
import chalk from 'chalk';
import { SandboxManager } from './sandbox.js';
import { isSensitivePath } from './sensitive.js';
import { promptQueue } from '../prompt/interactive.js';
import { AccessType } from '../types.js';

export interface PermissionCheckResult {
  allowed: boolean;
  reason?: string;
  isSessionCached?: boolean;
}

export class PermissionEngine {
  private sandbox: SandboxManager;
  private filterMode: boolean;

  // Session grants
  private sessionAllowedFiles = new Set<string>(); // Files approved with [A]lways
  private externalFolderGrants = new Map<string, AccessType>(); // External folders approved with [S]ession

  constructor(sandbox: SandboxManager, filterMode: boolean) {
    this.sandbox = sandbox;
    this.filterMode = filterMode;
  }

  public isFilterMode(): boolean {
    return this.filterMode;
  }

  /**
   * Check if reading a file is allowed
   */
  public async checkReadPermission(filePath: string): Promise<PermissionCheckResult> {
    const canonicalPath = this.sandbox.resolveCanonicalPath(filePath);
    const relativeDisplay = this.sandbox.getRelativeDisplayPath(canonicalPath);

    // 1. Sensitive file check (even inside CWD)
    const sensitive = isSensitivePath(canonicalPath);
    if (sensitive.isSensitive) {
      console.log(chalk.bold.red(`\n⚠️  SECURITY ALERT: Claude is requesting to READ sensitive file: ${chalk.underline(relativeDisplay)}`));
      console.log(chalk.yellow(`   Reason: ${sensitive.reason}`));

      const answer = await promptQueue.askChoice(
        chalk.bold(`   Allow Claude to read this sensitive file? [Y]es once / [N]o (default: N): `),
        ['Y', 'N'],
        'N'
      );

      if (answer !== 'Y') {
        return { allowed: false, reason: `User denied access to sensitive file: ${relativeDisplay}` };
      }
      return { allowed: true };
    }

    // 2. Check if inside CWD
    if (this.sandbox.isInsideCwd(canonicalPath)) {
      return { allowed: true };
    }

    // 3. Outside CWD - check cached external grants
    const externalGrant = this.getCachedExternalFolderGrant(canonicalPath);
    if (externalGrant === 'read' || externalGrant === 'both') {
      return { allowed: true, isSessionCached: true };
    }

    // 4. Outside CWD - prompt developer
    const folder = path.dirname(canonicalPath);
    console.log(chalk.bold.yellow(`\n📂 EXTERNAL FILE ACCESS: Claude wants to READ outside working directory:`));
    console.log(chalk.cyan(`   File:   ${canonicalPath}`));
    console.log(chalk.cyan(`   Folder: ${folder}`));

    const permChoice = await promptQueue.askChoice(
      chalk.bold(`   Grant access? [R]ead / [B]oth (Read+Write) / [N]o (default: N): `),
      ['R', 'B', 'N'],
      'N'
    );

    if (permChoice === 'N') {
      return { allowed: false, reason: `User denied external read access to: ${canonicalPath}` };
    }

    const scopeChoice = await promptQueue.askChoice(
      chalk.bold(`   Permission scope? [O]nce / [S]ession for this folder (default: O): `),
      ['O', 'S'],
      'O'
    );

    const grantedType: AccessType = permChoice === 'B' ? 'both' : 'read';

    if (scopeChoice === 'S') {
      this.grantExternalFolder(folder, grantedType);
      console.log(chalk.green(`   ✔ Cached '${grantedType}' permission for folder: ${folder} for this session.`));
    }

    return { allowed: true };
  }

  /**
   * Check if write/patch/delete is allowed
   */
  public async checkWritePermission(
    filePath: string,
    action: 'write' | 'patch' | 'delete',
    renderDiffPrompt?: () => void
  ): Promise<PermissionCheckResult> {
    const canonicalPath = this.sandbox.resolveCanonicalPath(filePath);
    const relativeDisplay = this.sandbox.getRelativeDisplayPath(canonicalPath);

    // 1. Sensitive file check
    const sensitive = isSensitivePath(canonicalPath);
    if (sensitive.isSensitive) {
      console.log(chalk.bold.red(`\n⚠️  SECURITY ALERT: Claude is requesting to ${action.toUpperCase()} sensitive file: ${chalk.underline(relativeDisplay)}`));
      console.log(chalk.yellow(`   Reason: ${sensitive.reason}`));

      if (renderDiffPrompt) renderDiffPrompt();

      const answer = await promptQueue.askChoice(
        chalk.bold(`   Allow Claude to ${action} this sensitive file? [Y]es once / [N]o (default: N): `),
        ['Y', 'N'],
        'N'
      );

      if (answer !== 'Y') {
        return { allowed: false, reason: `User denied permission to ${action} sensitive file: ${relativeDisplay}` };
      }
      return { allowed: true };
    }

    // 2. Check if inside CWD
    if (this.sandbox.isInsideCwd(canonicalPath)) {
      // In default mode (no --filter), auto-approve inside CWD
      if (!this.filterMode) {
        return { allowed: true };
      }

      // In --filter mode: check if this file was already approved with [A]lways for this session
      if (this.sessionAllowedFiles.has(canonicalPath)) {
        return { allowed: true, isSessionCached: true };
      }

      // Prompt in --filter mode
      console.log(chalk.bold.yellow(`\n🔍 EDIT FILTER MODE: Claude requests to ${action.toUpperCase()} file: ${chalk.underline(relativeDisplay)}`));
      if (renderDiffPrompt) {
        renderDiffPrompt();
      }

      const choice = await promptQueue.askChoice(
        chalk.bold(`   Approve this ${action}? [Y]es once / [A]lways this file (session) / [N]o (default: N): `),
        ['Y', 'A', 'N'],
        'N'
      );

      if (choice === 'N') {
        return { allowed: false, reason: `User rejected ${action} for file: ${relativeDisplay}` };
      }

      if (choice === 'A') {
        this.sessionAllowedFiles.add(canonicalPath);
        console.log(chalk.green(`   ✔ Cached approval for '${relativeDisplay}' for the rest of this session.`));
      }

      return { allowed: true };
    }

    // 3. Outside CWD - check cached external grants
    const externalGrant = this.getCachedExternalFolderGrant(canonicalPath);
    if (externalGrant === 'write' || externalGrant === 'both') {
      // If --filter mode is enabled, still show diff for review
      if (this.filterMode && !this.sessionAllowedFiles.has(canonicalPath)) {
        console.log(chalk.bold.yellow(`\n🔍 EDIT FILTER MODE (External): Claude requests to ${action.toUpperCase()} file: ${canonicalPath}`));
        if (renderDiffPrompt) renderDiffPrompt();

        const choice = await promptQueue.askChoice(
          chalk.bold(`   Approve external ${action}? [Y]es once / [A]lways this file / [N]o (default: N): `),
          ['Y', 'A', 'N'],
          'N'
        );

        if (choice === 'N') {
          return { allowed: false, reason: `User rejected external ${action} for file: ${canonicalPath}` };
        }
        if (choice === 'A') {
          this.sessionAllowedFiles.add(canonicalPath);
        }
      }
      return { allowed: true, isSessionCached: true };
    }

    // 4. Outside CWD without cached grant
    const folder = path.dirname(canonicalPath);
    console.log(chalk.bold.yellow(`\n📂 EXTERNAL FILE ACCESS: Claude wants to ${action.toUpperCase()} outside working directory:`));
    console.log(chalk.cyan(`   File:   ${canonicalPath}`));
    console.log(chalk.cyan(`   Folder: ${folder}`));

    if (renderDiffPrompt) renderDiffPrompt();

    const permChoice = await promptQueue.askChoice(
      chalk.bold(`   Grant write access? [W]rite / [B]oth (Read+Write) / [N]o (default: N): `),
      ['W', 'B', 'N'],
      'N'
    );

    if (permChoice === 'N') {
      return { allowed: false, reason: `User denied external write access to: ${canonicalPath}` };
    }

    const scopeChoice = await promptQueue.askChoice(
      chalk.bold(`   Permission scope? [O]nce / [S]ession for this folder (default: O): `),
      ['O', 'S'],
      'O'
    );

    const grantedType: AccessType = permChoice === 'B' ? 'both' : 'write';

    if (scopeChoice === 'S') {
      this.grantExternalFolder(folder, grantedType);
      console.log(chalk.green(`   ✔ Cached '${grantedType}' permission for folder: ${folder} for this session.`));
    }

    return { allowed: true };
  }

  /**
   * Grant external folder permission for this session
   */
  public grantExternalFolder(folderPath: string, accessType: AccessType): void {
    const canonical = this.sandbox.resolveCanonicalPath(folderPath);
    this.externalFolderGrants.set(canonical, accessType);
  }

  /**
   * Check if an external folder has a cached grant
   */
  public getCachedExternalFolderGrant(filePath: string): AccessType | undefined {
    const canonical = this.sandbox.resolveCanonicalPath(filePath);

    for (const [folder, accessType] of this.externalFolderGrants.entries()) {
      if (process.platform === 'win32') {
        if (
          canonical.toLowerCase() === folder.toLowerCase() ||
          canonical.toLowerCase().startsWith(folder.toLowerCase() + path.sep)
        ) {
          return accessType;
        }
      } else {
        if (canonical === folder || canonical.startsWith(folder + path.sep)) {
          return accessType;
        }
      }
    }
    return undefined;
  }
}
