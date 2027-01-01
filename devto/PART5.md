---
title: "LocalWriteAgent-MCP Part 5: Community-Driven Hardening — Hardlink Guard, --tracked-only, Undo/Redo, and PR CI"
published: false
description: "Implementing every security and UX suggestion from the DEV community in LocalWriteAgent-MCP v3.1.0: hardlink bypass protection, Git-tracked-only mode, in-session Undo/Redo, clean npm builds, relay cache eviction, and automated PR checks."
series: "LocalWriteAgent-MCP"
cover_image: https://localwrite-mcp.pages.dev/screenshots/part5-cover.jpg
tags: showdev, discuss, mcp, security
---

![LocalWriteAgent-MCP Part 5 Cover](https://localwrite-mcp.pages.dev/screenshots/part5-cover.jpg)

After [Part 4](https://dev.to/necoz/localwriteagent-mcp-part-4-full-screen-tui-clickable-confirmations-hot-reset-keys-55m6), the DEV community dropped some razor-sharp security and DX suggestions across the comment threads of Parts 1 through 4. Instead of letting them sit on a backlog, **`localwriteagent@3.1.0`** ships all of them—plus full GitHub Community Standards and automated PR checks.

**Quickstart (zero install, version-pinned):**

```bash
npx localwriteagent@3.1.0
```

**Repository:** [QuantumTechCoder/LocalWriteAgent-MCP](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP)

---

## What Changed in `v3.1.0` (And Who Suggested It)

### 1. Hardlink Guard (`nlink > 1`) — Suggested by `@maxbuildsdev` (Part 1)

Even with canonical path resolution (`fs.realpathSync`) and sensitive-file detection (`.env`, `.npmrc`, SSH keys), someone with local write access—or a sneaky script—could create a hardlink like `ln .env notes.txt`. Because `notes.txt` has a benign filename and lives inside the workspace, `realpathSync` resolves to `notes.txt`, not `.env`.

In `v3.1.0`, `PermissionEngine` now inspects `fs.lstatSync(canonicalPath).nlink` before both reads and writes. If `nlink > 1`, auto-approve (`--yes`) is bypassed and you get an explicit interactive confirmation prompt warning that the file is hardlinked.

---

### 2. Git-Tracked-Only Mode (`--tracked-only`) — Suggested by `@effessdev` (Part 3)

Want to guarantee Claude can **never** touch untracked scratch files, build artifacts, or local config files—even if they aren't on the sensitive-file list?

Start the listener with:

```bash
npx localwriteagent@3.1.0 --tracked-only
```

Every `read_file`, `write_file`, `patch_file`, and `delete_file` call checks `git ls-files --error-unmatch` against the canonical path. Anything untracked is blocked before a diff or read is even allowed.

---

### 3. In-Session Undo & Redo (`u` / `r`) — Suggested by `@effessdev` (Part 3)

Made a mistake approving a patch, or want to roll back an edit immediately without touching `git checkout`?

Every `write_file`, `patch_file`, and `delete_file` now snapshots the previous file state (`Buffer | null`) in memory via `UndoManager`. While the TUI is idle, press:

- **`u`** — Undo the last file write, patch, or delete (restores exact bytes, or removes a newly created file).
- **`r`** — Redo the reverted change.
- **`--max-undo <n>`** (contributed by [@rajatkolhapure](https://github.com/rajatkolhapure) in [PR #7](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP/pull/7), plus `0` to disable) — Cap the in-memory undo stack (default `50`) or pass `--max-undo 0` to disable snapshots completely.

---

### 4. Clean `dist/` Before `tsc` — Suggested by `@nyaomaru` (Part 4)

Removing an old TypeScript source file doesn't automatically remove its compiled `.js` / `.d.ts` files from `agent/dist/`. In `v3.0.0`, stale artifacts like `dist/proxy.js` and `dist/security/e2ee.js` could linger if you published without wiping `dist/` first.

`agent/package.json` now runs:

```json
"clean": "node -e \"require('fs').rmSync('dist',{recursive:true,force:true})\"",
"build": "npm run clean && tsc",
"prepublishOnly": "npm run build"
```

Every `npm run build` and `npm publish` now packs a 100% clean build.

---

### 5. Relay `mcp_cli_tools_cache` Eviction on Reconnect — Suggested by `@chao_yan_0eca708448360655` (Part 4)

In `relay/app.py`, `mcp_cli_tools_cache[key]` was already cleared on hot-reset and disconnect, but not explicitly evicted inside `SessionRegistry.register()` when a fresh WebSocket connects. Adding `mcp_cli_tools_cache.pop(key, None)` on register eliminates any stale-cache race during rapid reconnects.

---

## Polishing the Repo for Contributors

Alongside `v3.1.0`, the repository now meets GitHub's Community Standards checklist and welcomes outside PRs:

- Added root `LICENSE` (GPL-3.0) and `CODE_OF_CONDUCT.md`.
- Added `.github/workflows/pr-check.yml` to automatically run `npm run build`, `npm test` (on both Ubuntu and Windows), and Python `relay/app.py` FastAPI `/health` verification on every pull request targeting `main`.
- Added screenshots to `README.md` showing the full-screen TUI, clickable diff review, OpenCode integration, and emergency hot-reset modals.
- Opened `good first issue` tickets for anyone looking to contribute!

![Full-Screen TUI Intro](https://raw.githubusercontent.com/QuantumTechCoder/LocalWriteAgent-MCP/main/web/public/screenshots/part4-tui-intro.png)

---

## Live Test: `v3.1.0` Diff Review & Instant Undo (`u`) in Action

Running `v3.1.0` in a real test directory with Claude.ai:

1. **Connected & ready** — the updated `Controls` bar now surfaces `u Undo • r Redo` right alongside scroll, copy, and quit:

![LocalWriteAgent-MCP v3.1.0 Connected TUI](https://raw.githubusercontent.com/QuantumTechCoder/LocalWriteAgent-MCP/main/web/public/screenshots/part5-v310-connected.png)

2. **Claude.ai calls `write_file`** to create `hello.txt`, triggering the interactive diff preview with clickable **Allow (Y)** / **Always (A)** / **Deny (N)** buttons:

![Interactive diff preview for hello.txt](https://raw.githubusercontent.com/QuantumTechCoder/LocalWriteAgent-MCP/main/web/public/screenshots/part5-diff-hello.png)

![Claude.ai confirms hello.txt creation](https://raw.githubusercontent.com/QuantumTechCoder/LocalWriteAgent-MCP/main/web/public/screenshots/part5-claude-hello.jpg)

![hello.txt created on disk](https://raw.githubusercontent.com/QuantumTechCoder/LocalWriteAgent-MCP/main/web/public/screenshots/part5-explorer-hello.png)

3. **Pressing `u` in the TUI** immediately reverts the creation (`↶ Undid creation (deleted hello.txt).`), removing `hello.txt` from disk—and pressing `r` redoes it cleanly:

![Pressing u in TUI undoes file creation](https://raw.githubusercontent.com/QuantumTechCoder/LocalWriteAgent-MCP/main/web/public/screenshots/part5-tui-undo.png)

![hello.txt removed on disk after Undo](https://raw.githubusercontent.com/QuantumTechCoder/LocalWriteAgent-MCP/main/web/public/screenshots/part5-explorer-after-undo.png)

---

## Try `v3.1.0`

```bash
npx localwriteagent@3.1.0 --tracked-only
```

What other security invariants or TUI ergonomics would make you trust an AI bridge on your daily-driver repo? Drop a comment below!
