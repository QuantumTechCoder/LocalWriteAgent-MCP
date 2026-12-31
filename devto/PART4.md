---
title: "LocalWriteAgent-MCP Part 4: Full-Screen TUI, Clickable Confirmations & Fail-Closed Receipts"
published: false
series: "LocalWriteAgent-MCP"
tags: showdev, discuss, mcp, security
---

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

## 4. Major Upgrade (`v3.0.0`): Full-Screen TUI with Clickable Buttons

Typing `y`/`n`/`a` into raw scrolling terminal output gets messy fast once diffs and OpenCode logs start flowing. `npx localwriteagent@3.0.0` replaces the plain CLI with a responsive, full-screen TUI (`agent/src/tui/`):

- **Animated Intro & Loading Screen (min. 2s):** Big blue-to-light-blue gradient `LocalWriteAgent-MCP` block title dropping into place, punchline, and Ubuntu-style red/white `Loading...` dots while generating your key and initializing.
- **Fullscreen Detection & Auto-Maximize:** Detects non-fullscreen terminals during loading, prompts to switch, and auto-maximizes cleanly right before the main workspace appears — with full `resize` handling so borders never break.
- **Startup OpenCode Prompt + Auto-Token:** Click `[ Yes ]` or `[ No ]` on startup to enable OpenCode; if `Yes`, LocalWriteAgent auto-generates your 48-character `LOCALWRITEAGENT_OPENCODE_TOKEN` and displays it in the header.
- **Clickable Confirmation Buttons:** Mouse-click (SGR mouse tracking), arrow-key + Enter, or press shortcut keys on `[ Allow Once ]`, `[ Always ]`, `[ Confirm Delete ]`, and `[ Deny ]` buttons in the bottom action dock.
- **One-Click Session Copy & Fort-Knox Hot-Reset Buttons:** Copy your `Session Key`, `OpenCode Key`, `OpenCode Model`, and `Folder Path` with one click (`⎘ Copy Session Info (c)`), or hit the red **`⚠ Hot-Reset LWA Token`** / **`⚠ Hot-Reset OpenCode Token`** emergency buttons if a key is ever exposed — invalidating the old key instantaneously across both the local agent and relay while preserving your write history.
- **Socket Rotation Race Fix (`agent/src/client.ts` + `relay/app.py`):** Fixed a WebSocket reconnect storm (`403 Session key already in use`) caused by stale retired sockets firing async `close` events after `rotateSessionKey()` or `connect()`. Every socket handler now guards `socket === this.ws`, `detachSocket()` strips listeners before retiring old sockets, and `SessionRegistry.unregister(key, ws)` refuses to evict a newer active socket.

---

## Try It Out

- **GitHub:** [QuantumTechCoder/LocalWriteAgent-MCP](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP)
- **CLI (npm):** `npx localwriteagent@3.0.0`
- **Suggestion Credit:** Thanks to **@obsidianstudio** for the security review on Part 3!
