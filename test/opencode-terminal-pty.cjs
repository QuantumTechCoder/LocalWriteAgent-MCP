const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { stripVTControlCharacters } = require('node:util');
const pty = require('node-pty');

const windows = process.platform === 'win32';
for (const shell of windows ? ['powershell.exe', 'C:/Program Files/Git/bin/bash.exe'] : ['bash']) {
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
      sessionId: 'ses_demo', workingDir: project, status: 'active', execution: 'docker', createdAt: Date.now(),
    });
    const powershell = shell === 'powershell.exe';
    const directory = powershell ? project : project.replaceAll('\\', '/');
    const command = `node --import ./test/terminal-fixture.mjs agent/dist/opencode/setup.js '${directory}' 'ses_demo' 'ABCDEFGHIJ'`;
    const args = powershell ? ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString(); ' + command] :
      ['-c', 'echo "$BASH_VERSION"; ' + command];
    const child = pty.spawn(shell, args, {
      env: { ...process.env, HOME: home, USERPROFILE: home }, cols: 180, rows: 25,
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
    const timer = setTimeout(() => child.kill(), 15000);
    const { exitCode } = await new Promise(resolve => child.onExit(resolve));
    clearTimeout(timer);
    t.diagnostic(output.trim());
    assert.equal(exitCode, 0);
    assert.match(output, /received=terminal-check/);
  });
}
