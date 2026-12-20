import { loadOpenCodeConfig } from './config.js';
import { launchTerminal } from './terminal.js';

if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY) {
  console.error('Run setup in an interactive terminal without pipes or redirection.');
  process.exitCode = 1;
} else {
  try {
    process.exitCode = await launchTerminal(loadOpenCodeConfig(), process.argv.slice(2));
  } catch {
    console.error('Check the approved absolute project path, active Docker session ID, listener key, Docker and OpenCode binaryPath.');
    process.exitCode = 1;
  }
}
