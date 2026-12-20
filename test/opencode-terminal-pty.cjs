const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { stripVTControlCharacters } = require('node:util');
const { spawnSync } = require('node:child_process');

const windows = process.platform === 'win32';
if (process.argv[2] === '--shell') {
  // Exit explicitly after checking the result. ConPTY can leave its pipe worker alive.
  checkShell(process.argv[3], process.argv[4]).then(() => process.exit(0), error => {
    fs.writeSync(2, String(error.stack || error) + '\n');
    process.exit(1);
  });
} else {
  const shells = windows ? ['powershell.exe', 'C:/Program Files/Git/bin/bash.exe'] : ['bash'];
  for (const shell of shells) runTest(shell);
}

function runTest(shell) {
  test(shell, async t => {
    const { SessionStore } = await import('../agent/dist/opencode/session-store.js');
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-')));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const project = path.join(home, 'My Project');
    const dataDir = path.join(home, '.localwriteagent');
    fs.mkdirSync(project);
    fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
      opencode: { dataDir, enabled: true, dockerTasks: true, allowedDirectories: [project] },
    }));
    await new SessionStore(dataDir, 'ABCDEFGHIJ', true).save({
      sessionId: 'ses_demo', workingDir: await fs.promises.realpath(project), status: 'active', execution: 'docker', createdAt: Date.now(),
    });
    // Bound native shutdown even if node-pty blocks the child event loop.
    const result = spawnSync(process.execPath, [__filename, '--shell', shell, home], {
      encoding: 'utf8', timeout: 25000, killSignal: 'SIGKILL',
    });
    t.diagnostic(result.stdout.trim());
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
  });
}

async function checkShell(shell, home) {
  const pty = require('node-pty');
  const project = path.join(home, 'My Project');
  const powershell = shell === 'powershell.exe';
  const directory = powershell ? project : project.replaceAll('\\', '/');
  const command = `node --import ./test/terminal-fixture.mjs agent/dist/opencode/setup.js '${directory}' 'ses_demo' 'ABCDEFGHIJ'`;
  const args = powershell ? ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString(); ' + command] :
    ['-c', 'echo "$BASH_VERSION"; ' + command];
  const child = pty.spawn(shell, args, {
    env: { ...process.env, HOME: home, USERPROFILE: home, LWA_FIXTURE_HOME: home }, cols: 180, rows: 25,
  });
  let output = '';
  let sent = false;
  child.onData(data => {
    output += stripVTControlCharacters(data);
    if (!sent && output.includes('stdinTTY=true')) {
      sent = true;
      child.write('terminal-check\r');
    }
  });
  let timer;
  let exited = false;
  try {
    const { exitCode } = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${shell}`)), 15000);
      child.onExit(resolve);
    });
    exited = true;
    assert.equal(exitCode, 0);
    assert.match(output, /received=terminal-check/);
  } finally {
    clearTimeout(timer);
    fs.writeSync(1, output.trim() + '\n');
    if (!exited) child.kill();
  }
}
