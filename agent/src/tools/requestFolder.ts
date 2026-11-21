import fs from 'node:fs';
import chalk from 'chalk';
import { SandboxManager } from '../security/sandbox.js';
import { PermissionEngine } from '../security/permissions.js';
import { promptQueue } from '../prompt/interactive.js';
import { AccessType, ToolResult } from '../types.js';

export async function executeRequestFolderAccess(
  args: { folder_path: string; access_type: AccessType; reason: string },
  sandbox: SandboxManager,
  permissions: PermissionEngine,
  requestId?: string | number
): Promise<ToolResult> {
  const { folder_path, access_type, reason } = args;

  if (!folder_path || !access_type || !reason) {
    return {
      isError: true,
      content: [{ type: 'text', text: 'Error: folder_path, access_type, and reason are all required' }],
    };
  }

  const canonicalPath = sandbox.resolveCanonicalPath(folder_path);

  if (sandbox.isInsideCwd(canonicalPath)) {
    return {
      isError: false,
      content: [
        {
          type: 'text',
          text: `The folder '${folder_path}' is already inside your active working directory. Full access is already granted.`,
        },
      ],
    };
  }

  console.log(chalk.bold.magenta(`\n╭─── FOLDER ACCESS REQUEST ─────────────────────────────────`));
  console.log(chalk.bold(`  Claude is requesting explicit access to external folder:`));
  console.log(chalk.cyan(`  Folder:      ${canonicalPath}`));
  console.log(chalk.cyan(`  Access Type: ${access_type.toUpperCase()}`));
  console.log(chalk.yellow(`  Reason:      "${reason}"`));
  console.log(chalk.bold.magenta(`╰──────────────────────────────────────────────────────────`));

  const choice = await promptQueue.askChoice(
    chalk.bold(`  Grant this access? [Y]es / [N]o (default: N): `),
    ['Y', 'N'],
    'N',
    requestId
  );

  if (choice !== 'Y') {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `[Access Denied] Developer declined access to folder '${folder_path}'.`,
        },
      ],
    };
  }

  const scopeChoice = await promptQueue.askChoice(
    chalk.bold(`  Scope of grant? [O]nce / [S]ession for all files in this folder (default: S): `),
    ['O', 'S'],
    'S',
    requestId
  );

  if (scopeChoice === 'S') {
    permissions.grantExternalFolder(canonicalPath, access_type);
    console.log(chalk.green(`  ✔ Session grant saved for '${canonicalPath}' (${access_type}).`));
  }

  const exists = fs.existsSync(canonicalPath);
  return {
    isError: false,
    content: [
      {
        type: 'text',
        text: `Access granted! Folder '${folder_path}' is now accessible for ${access_type} operations (Scope: ${
          scopeChoice === 'S' ? 'Entire Session' : 'Single Action'
        }). Folder ${exists ? 'exists on disk.' : 'does not currently exist on disk.'}`,
      },
    ],
  };
}
