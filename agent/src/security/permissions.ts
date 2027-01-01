import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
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
  private autoApprove: boolean; // true if --yes / --unrestricted is specified
  private trackedOnly: boolean;

  // Session grants
  private sessionAllowedFiles = new Set<string>(); // Files approved with [A]lways
  private externalFolderGrants = new Map<string, AccessType>(); // External folders approved with [S]ession

  constructor(sandbox: SandboxManager, autoApprove: boolean = false, trackedOnly: boolean = false) {
    this.sandbox = sandbox;
    this.autoApprove = autoApprove;
    this.trackedOnly = trackedOnly;
  }

  private isGitTracked(canonicalPath: string): boolean {
    try {
      execFileSync('git', ['ls-files', '--error-unmatch', canonicalPath], {
        cwd: this.sandbox.getCanonicalCwd(),
        stdio: 'ignore',
      });
      return true;
    } catch {
      return false;
    }
  }

  private async checkHardlink(
    canonicalPath: string,
    relativeDisplay: string,
    action: string,
    requestId?: string | number
  ): Promise<PermissionCheckResult | null> {
    try {
      if (!fs.existsSync(canonicalPath)) return null;
      const stat = fs.lstatSync(canonicalPath);
      if (!stat.isFile() || stat.nlink <= 1) return null;
      console.log(
        chalk.bold.red(`\n⚠️  SECURITY ALERT: HARDLINK DETECTED (nlink=${stat.nlink}) for ${chalk.underline(relativeDisplay)}`)
      );
      console.log(chalk.yellow('   This file shares an inode with another path on disk (possible .env/secret hardlink bypass).'));
      const answer = await promptQueue.askChoice(
        chalk.bold(`   Allow Claude to ${action} this hardlinked file? [Y]es once / [N]o (default: N): `),
        ['Y', 'N'],
        'N',
        requestId
      );
      if (answer !== 'Y') {
        return { allowed: false, reason: `User denied ${action} on hardlinked path (nlink=${stat.nlink}): ${relativeDisplay}` };
      }
      return { allowed: true };
    } catch {
      return null;
    }
  }

  public isAutoApprove(): boolean {
    return this.autoApprove;
  }

  /**
   * Check if reading a file or directory is allowed
   */
  public async checkReadPermission(
    targetPath: string,
    requestId?: string | number
  ): Promise<PermissionCheckResult> {
    const canonicalPath = this.sandbox.resolveCanonicalPath(targetPath);
    const relativeDisplay = this.sandbox.getRelativeDisplayPath(canonicalPath);

    if (this.trackedOnly && !this.isGitTracked(canonicalPath)) {
      return { allowed: false, reason: `Tracked-only mode (--tracked-only) blocked read of untracked file: ${relativeDisplay}` };
    }

    const hardlink = await this.checkHardlink(canonicalPath, relativeDisplay, 'read', requestId);
    if (hardlink) return hardlink;

    // 1. Sensitive file check (even inside CWD)
    const sensitive = isSensitivePath(canonicalPath);
    if (sensitive.isSensitive) {
      console.log(
        chalk.bold.red(`\n⚠️  SECURITY ALERT: Claude is requesting to READ sensitive path: ${chalk.underline(relativeDisplay)}`)
      );
      console.log(chalk.yellow(`   Reason: ${sensitive.reason}`));

      const answer = await promptQueue.askChoice(
        chalk.bold(`   Allow Claude to read this sensitive path? [Y]es once / [N]o (default: N): `),
        ['Y', 'N'],
        'N',
        requestId
      );

      if (answer !== 'Y') {
        return { allowed: false, reason: `User denied access to sensitive path: ${relativeDisplay}` };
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
    console.log(chalk.cyan(`   Path:   ${canonicalPath}`));
    console.log(chalk.cyan(`   Folder: ${folder}`));

    const permChoice = await promptQueue.askChoice(
      chalk.bold(`   Grant access? [R]ead / [B]oth (Read+Write) / [N]o (default: N): `),
      ['R', 'B', 'N'],
      'N',
      requestId
    );

    if (permChoice === 'N') {
      return { allowed: false, reason: `User denied external read access to: ${canonicalPath}` };
    }

    const scopeChoice = await promptQueue.askChoice(
      chalk.bold(`   Permission scope? [O]nce / [S]ession for this folder (default: O): `),
      ['O', 'S'],
      'O',
      requestId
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
    renderDiffPrompt?: () => void,
    requestId?: string | number
  ): Promise<PermissionCheckResult> {
    const canonicalPath = this.sandbox.resolveCanonicalPath(filePath);
    const relativeDisplay = this.sandbox.getRelativeDisplayPath(canonicalPath);

    if (this.trackedOnly && !this.isGitTracked(canonicalPath)) {
      return { allowed: false, reason: `Tracked-only mode (--tracked-only) blocked ${action} on untracked file: ${relativeDisplay}` };
    }

    const hardlink = await this.checkHardlink(canonicalPath, relativeDisplay, action, requestId);
    if (hardlink) return hardlink;

    // 1. Sensitive file check
    const sensitive = isSensitivePath(canonicalPath);
    if (sensitive.isSensitive) {
      console.log(
        chalk.bold.red(
          `\n⚠️  SECURITY ALERT: Claude is requesting to ${action.toUpperCase()} sensitive file: ${chalk.underline(
            relativeDisplay
          )}`
        )
      );
      console.log(chalk.yellow(`   Reason: ${sensitive.reason}`));

      if (renderDiffPrompt) renderDiffPrompt();

      const answer = await promptQueue.askChoice(
        chalk.bold(`   Allow Claude to ${action} this sensitive file? [Y]es once / [N]o (default: N): `),
        ['Y', 'N'],
        'N',
        requestId
      );

      if (answer !== 'Y') {
        return { allowed: false, reason: `User denied permission to ${action} sensitive file: ${relativeDisplay}` };
      }
      return { allowed: true };
    }

    // 2. Check if inside CWD
    if (this.sandbox.isInsideCwd(canonicalPath)) {
      // CRITICAL RULE (C2): delete_file ALWAYS requires interactive confirmation, even with --yes / autoApprove!
      if (action === 'delete') {
        console.log(chalk.bold.red(`\n🗑️  DELETE FILE REQUEST: Claude wants to DELETE file: ${chalk.underline(relativeDisplay)}`));
        if (renderDiffPrompt) renderDiffPrompt();

        const delChoice = await promptQueue.askChoice(
          chalk.bold.red(`   CONFIRM DELETION: Are you sure you want to delete '${relativeDisplay}'? [Y]es / [N]o (default: N): `),
          ['Y', 'N'],
          'N',
          requestId
        );

        if (delChoice !== 'Y') {
          return { allowed: false, reason: `User rejected file deletion: ${relativeDisplay}` };
        }
        return { allowed: true };
      }

      // If unrestricted / autoApprove mode (--yes) is active, auto-approve writes and patches inside CWD
      if (this.autoApprove) {
        return { allowed: true };
      }

      // Default mode (Safe Edit Filter Mode):
      // Check if file was already approved with [A]lways for this session
      if (this.sessionAllowedFiles.has(canonicalPath)) {
        return { allowed: true, isSessionCached: true };
      }

      // Prompt developer with color diff
      console.log(
        chalk.bold.yellow(`\n🔍 EDIT REVIEW (Default Safe Mode): Claude requests to ${action.toUpperCase()} file: ${chalk.underline(relativeDisplay)}`)
      );
      if (renderDiffPrompt) {
        renderDiffPrompt();
      }

      const choice = await promptQueue.askChoice(
        chalk.bold(`   Approve this ${action}? [Y]es once / [A]lways this file (session) / [N]o (default: N): `),
        ['Y', 'A', 'N'],
        'N',
        requestId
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
      if (action === 'delete') {
        console.log(chalk.bold.red(`\n🗑️  EXTERNAL DELETE REQUEST: Claude wants to DELETE external file: ${canonicalPath}`));
        if (renderDiffPrompt) renderDiffPrompt();

        const delChoice = await promptQueue.askChoice(
          chalk.bold.red(`   CONFIRM EXTERNAL DELETION: Delete '${canonicalPath}'? [Y]es / [N]o (default: N): `),
          ['Y', 'N'],
          'N',
          requestId
        );

        if (delChoice !== 'Y') {
          return { allowed: false, reason: `User rejected external file deletion: ${canonicalPath}` };
        }
        return { allowed: true };
      }

      // In safe mode (not autoApprove) and not yet session approved, show diff
      if (!this.autoApprove && !this.sessionAllowedFiles.has(canonicalPath)) {
        console.log(chalk.bold.yellow(`\n🔍 EXTERNAL EDIT REVIEW: Claude requests to ${action.toUpperCase()} file: ${canonicalPath}`));
        if (renderDiffPrompt) renderDiffPrompt();

        const choice = await promptQueue.askChoice(
          chalk.bold(`   Approve external ${action}? [Y]es once / [A]lways this file / [N]o (default: N): `),
          ['Y', 'A', 'N'],
          'N',
          requestId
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
      'N',
      requestId
    );

    if (permChoice === 'N') {
      return { allowed: false, reason: `User denied external write access to: ${canonicalPath}` };
    }

    const scopeChoice = await promptQueue.askChoice(
      chalk.bold(`   Permission scope? [O]nce / [S]ession for this folder (default: O): `),
      ['O', 'S'],
      'O',
      requestId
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
