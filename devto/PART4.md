---
title: "LocalWriteAgent-MCP Part 4: Fail-Closed Tool Receipts & Post-Apply Race Guards"
published: false
series: "LocalWriteAgent-MCP"
tags: showdev, discuss, mcp, security
---

Following [Part 3](https://dev.to/necoz/localwriteagent-mcp-part-3-closing-the-split-view-relay-gap-snapshot-drift-protection-1605), **@obsidianstudio** left a sharp security review in the comments pointing out three edge cases in our bound-session `tools/list` forwarding and `--opencode-review` drift guard. All three are now shipped in `npx localwriteagent@2.1.2`:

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

## Try It Out

- **GitHub:** [QuantumTechCoder/LocalWriteAgent-MCP](https://github.com/QuantumTechCoder/LocalWriteAgent-MCP)
- **CLI (npm):** `npx localwriteagent@2.1.2`
- **Suggestion Credit:** Thanks to **@obsidianstudio** for the security review on Part 3!
