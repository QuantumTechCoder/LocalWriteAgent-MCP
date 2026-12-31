---
title: "LocalWriteAgent-MCP Part 4: Full-Screen TUI, Clickable Confirmations & Hot-Reset Keys"
published: true
series: "LocalWriteAgent-MCP"
cover_image: https://localwrite-mcp.pages.dev/screenshots/part4-cover.jpg
tags: showdev, mcp, node, security
devto_url: https://dev.to/necoz/localwriteagent-mcp-part-4-full-screen-tui-clickable-confirmations-hot-reset-keys-55m6
devto_alt_url: https://dev.to/startupcafe/localwriteagent-mcp-part-4-full-screen-tui-clickable-confirmations-hot-reset-keys-3m5k
---

![LocalWriteAgent-MCP Part 4 Cover](https://localwrite-mcp.pages.dev/screenshots/part4-cover.jpg)

Following [Part 3](https://dev.to/necoz/localwriteagent-mcp-part-3-closing-the-split-view-relay-gap-snapshot-drift-protection-1605), **@obsidianstudio** left a sharp security review in the comments pointing out three edge cases in our bound-session `tools/list` forwarding and `--opencode-review` drift guard. All three are now shipped alongside a major **v3.0.0 TUI upgrade** in `npx localwriteagent@3.0.0`:

---

## 1. Verifiable `_meta` Receipts on Forwarded `tools/list`

In `agent/src/client.ts`, when the local CLI answers a forwarded `tools/list` request, it already returns the full pinned `EXPECTED_MCP_TOOLS` (both descriptions and JSON `inputSchema`). It now also attaches an MCP `_meta` receipt containing:
- `manifest_sha256`: canonical SHA-256 of the entire served tool list.
- `tool_hashes`: per-tool SHA-256 map (`{ [tool.name]: sha256 }`).

On the relay side (`relay/app.py`), `log_buffer` records the `session_hash` and `manifest_sha256` prefix on `/logs` (zero-knowledge metadata only) so you can audit exactly what manifest hash was served.

---

## 2. Fail-Closed Bound Sessions (No Static Fallback)

Previously, if a session was already bound to a `session_key` and `claude.ai` re-requested `tools/list` while the local CLI tunnel was momentarily disconnected, `relay/app.py` caught the error and fell back to the relay's static `PUBLIC_TOOLS` — reopening the split-view gap.

Now:
- `relay/app.py` caches the CLI's last verified `tools/list` response in `mcp_cli_tools_cache[bound_key]`.
- If the tunnel drops momentarily, the relay returns that cached **CLI-verified** response instead of `PUBLIC_TOOLS`.
- If no CLI-verified response was ever cached for that bound session, it **fails closed** with HTTP `503` (`-32000: Bound local CLI tunnel is disconnected; refusing fallback to static relay tools.`).

---

## 3. Canonical Path Normalization & Post-Apply Verification in `--opencode-review`

In `agent/src/opencode/review.ts`:
- `verifyBaseUnchanged` now canonicalizes both `checkout.source` and `checkout.baseline` with `fs.realpath` before hashing touched files, eliminating Windows 8.3 short-path mismatches (`RUNNER~1` vs. `runneradmin`).
- Added `verifyPostApply(checkout, patchPath)`, which runs inside the review lock **right after `git apply`** to confirm `HEAD` still equals `checkout.commit` and every touched file matches `checkout.workspace` — catching any editor or commit race that happens during `git apply`.
- Added regression tests in `test/opencode-checkout.test.js` covering uncanonicalized paths, pre-apply local drift, post-apply race detection, and `HEAD` drift.

---

## 4. Major Upgrade (`v3.0.0`): Full-Screen TUI, Clickable Buttons & Hot-Reset Keys

Typing `y`/`n`/`a` into raw scrolling terminal output gets messy fast once diffs and OpenCode logs start flowing. `npx localwriteagent@3.0.0` replaces the plain CLI with a responsive, full-screen TUI (`agent/src/tui/`):

### Animated `figlet` Intro, Fullscreen Auto-Maximize & OpenCode Model Picker
- **Animated Intro & Loading Screen (min. 2s post-animation):** Renders `LOCALWRITE AGENT-MCP` in `figlet` `ANSI Regular` with a blue-to-light-blue gradient, punchline, and Ubuntu-style red/white `Loading...` dots while initializing (`Q` or `Ctrl+C` quits anytime).
- **Fullscreen Detection & Auto-Maximize:** Prompts during loading if not fullscreen, then auto-maximizes cleanly right before launching the workspace, with full `resize` responsiveness.

![LocalWriteAgent-MCP v3.0.0 animated intro screen](https://localwrite-mcp.pages.dev/screenshots/part4-tui-intro.png)

- **Startup OpenCode Prompt + Clickable Model Picker:** Click **`[ Yes (Start OpenCode) ]`** or **`[ No (File Tools Only) ]`** on startup, choose whether to kill or reuse any existing `opencode serve`, and pick your OpenCode model with one click — LocalWriteAgent auto-generates your 48-character `LOCALWRITEAGENT_OPENCODE_TOKEN` and displays it in the header.

![Clickable startup OpenCode prompt inside LocalWriteAgent-MCP v3.0.0 TUI](https://localwrite-mcp.pages.dev/screenshots/part4-tui-opencode-prompt.png)

![Clickable OpenCode model picker inside LocalWriteAgent-MCP v3.0.0 TUI](https://localwrite-mcp.pages.dev/screenshots/part4-tui-model-picker.png)

### Live Diff Review, OpenCode Delegation & Rendered Results
- **Clickable Confirmation Buttons:** Mouse-click (SGR mouse tracking), arrow-key + Enter, or press shortcut keys on `[ Allow (Y) ]`, `[ A ]`, `[ Always (a) ]`, `[ Confirm Delete ]`, and `[ Deny (N) ]` in the bottom action dock:

![Interactive file diff preview with clickable Allow/Always/Deny buttons](https://localwrite-mcp.pages.dev/screenshots/part4-tui-diff-preview.png)

![Initial cyber HI landing page built via LocalWriteAgent-MCP](https://localwrite-mcp.pages.dev/screenshots/part4-rendered-hi.jpg)

![Delegating scroll-scramble animation to OpenCode via LocalWriteAgent-MCP v3.0.0](https://localwrite-mcp.pages.dev/screenshots/part4-tui-opencode-run.jpg)

![Scroll-scramble animation built by OpenCode via Claude.ai](https://localwrite-mcp.pages.dev/screenshots/part4-rendered-scramble.jpg)

### One-Click Session Copy & Fort-Knox Hot-Reset Keys
- **One-Click `⎘ Copy Session Info (c)`:** Copies `Session Key`, `OpenCode Key`, `OpenCode Model`, and `Folder Path` in one click.
- **Fort-Knox Hot-Reset Buttons:** Hit **`⚠ Hot-Reset LWA Token`** or **`⚠ Hot-Reset OpenCode Token`** in the top bar if a key is ever exposed — after confirming the emergency modal, the old key is invalidated instantaneously across both the local agent and relay while preserving your write/session history.
- **Socket Rotation Race Fix (`agent/src/client.ts` + `relay/app.py`):** Fixed a WebSocket reconnect storm (`403 Session key already in use`) caused by stale retired sockets firing async `close` events after `rotateSessionKey()` or `connect()`.

---

## 5. Bugs We Hit & Fixed Building v3.0.0

1. **Staggered ASCII Title Rows (`agent/src/tui/app.ts` + `asciiTitle.ts`):** Centering each line of the title *independently* after trimming trailing spaces shifted shorter rows horizontally by 1–3 columns, and trailing spaces up to `cols` triggered Windows Terminal auto-wrap. Fixed by computing one shared `titlePad` for the whole block and rendering with `figlet` (`ANSI Regular`).
2. **`Ctrl+C` / `Q` Ignored During Loading (`agent/src/tui/app.ts`):** `SIGINT` listeners were attached after `playIntroAndLoad` and `client.connect()`, leaving users stuck if they ran the command by mistake. Added `tuiApp.onQuit()` and `Q` / `Ctrl+C` handling directly inside the intro loop.
3. **`403` Reconnect Storm After Hot-Reset (`agent/src/client.ts` + `relay/app.py`):** `rotateSessionKey()` reset `isIntentionalClose = false` synchronously before the retired WebSocket's async `close` event fired, spawning duplicate parallel connections against the relay. Fixed by stripping listeners via `detachSocket()`, guarding every handler with `socket === this.ws`, clearing pending `reconnectTimer`s in `connect()`, and checking socket identity in `SessionRegistry.unregister(key, ws)`.
4. **Session-Bound `init` `NameError` (`relay/app.py`):** Caught during FastAPI `TestClient` verification of `X-Session-Key` / `?session_key=` binding and fixed to use `KEY_REGEX` + `len(set(init_key)) >= 8` alongside fail-closed `503` checks.

![Emergency Hot-Reset LWA Token confirmation modal](https://localwrite-mcp.pages.dev/screenshots/part4-hotreset-lwa-modal.jpg)

![Emergency Hot-Reset OpenCode Token confirmation modal](https://localwrite-mcp.pages.dev/screenshots/part4-hotreset-oc-modal.jpg)

![Claude.ai confirming old hot-reset keys are rejected immediately](https://localwrite-mcp.pages.dev/screenshots/part4-claude-old-keys-rejected.jpg)

![Claude.ai verifying newly rotated keys copied from the TUI](https://localwrite-mcp.pages.dev/screenshots/part4-claude-new-keys-work.png)

---

## Try It Out

- **GitHub:** [QuantumTechCoder/LocalWriteAgent-MCP](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP)
- **CLI (npm):** `npx localwriteagent@3.0.0`
- **Suggestion Credit:** Thanks to **@obsidianstudio** for the security review on Part 3!
