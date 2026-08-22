# Change Log

## 1.1.0

### Added

- **Auto-accept mode**, off by default and armed per window with **Toggle Auto-Accept** — the same
  shape as Claude Code's own shift+tab auto-accept. While armed, Claude Code's permission prompts are
  answered for you and never appear; the status bar turns amber and counts what has been approved, so
  the mode is never invisible. Arming asks for confirmation the first time, and auto-accept never
  survives a window reload.
- `claudeNotifier.autoAccept.deny` — case-insensitive patterns that veto an automatic approval,
  matched against the tool name, the shell command, and the whole argument object. The defaults cover
  changes that cannot be undone: forced deletion, force pushes, hard resets, `git clean`, publishing,
  dropping tables, piping a download into a shell, disk and power commands. Anything matching is left
  for you to answer yourself.
- `claudeNotifier.autoAccept.tools` — which tools may be approved, `*` by default. Narrow it to keep
  approving edits automatically while still being asked about commands.
- `claudeNotifier.autoAccept.expireMinutes` — disarm again automatically after a set time.

### Notes

- **Approval is refused unless a live, armed window says otherwise.** The hook's presence grants
  nothing by itself: it asks the VS Code window that owns the project, and a closed window, a timeout,
  an unreadable payload, a call naming no tool, or an invalid pattern in the deny list all leave you at
  the ordinary prompt. The hook prints nothing in those cases, which is Claude Code's "no decision" —
  silence is never approval — and it always exits `0`, since a non-zero exit would *block* the call.
- **The blocking hook entry is only installed while armed**, so a machine with the mode off never pays
  a process spawn before a tool call. An entry left behind by a window that was killed while armed is
  pruned on the next activation or heartbeat.
- **This answers Claude Code's own permission prompts.** It cannot answer a `[y/N]` question printed by
  a program *inside* a Bash call — git, npm, or an installer — because those never reach a hook.
- Every automatic approval is written to the log with the command or path it covered. Since the prompt
  it answers is never shown, that log is the only record it happened.

## 1.0.1

### Fixed

- **Uninstalling left every project silently un-notified.** Removing the extension deleted the global
  storage directory holding `claude-notifier-hook.js` but left the hook entries in
  `~/.claude/settings.json` pointing at it. Because those entries are `async` command hooks, Claude
  Code reported nothing: each permission prompt and each turn ran `node` against a missing file, which
  exited with `Cannot find module`, and notifications simply stopped. The extension now registers a
  `vscode:uninstall` script that takes its entries back out of Claude Code's settings, so uninstalling
  cannot leave a hook pointing at nothing. Reinstalling and running **Install or Repair Hook** fixes an
  installation already in that state.
- **The log now names a hook that points at a missing script**, the one failure mode with no other
  symptom, and the status bar shows a warning for it rather than the usual bell.
- **Install or Repair Hook repairs a missing script**, not just missing settings entries — the entries
  can name exactly the right path with nothing there to run.
- **A vanished hook script is restored mid-session** instead of waiting for the next window reload, so
  a disk cleaner or an interrupted update no longer silences notifications until a restart.
- **A drive-letter case difference no longer counts as a stale hook.** VS Code reports global storage
  as `c:\Users\…` where a hand-edit says `C:\Users\…`; comparing those as different paths made every
  activation decide the hook was out of date and rewrite `~/.claude/settings.json`.
- **`vsce package` failed on a fresh clone** because `images/icon.png` is generated rather than
  committed, and nothing ran the generator. `vscode:prepublish` now does, via `npm run build:icon`.
- Named the remaining `StopFailure` error types in notification text — `oauth_org_not_allowed`,
  `invalid_request`, `model_not_found` and `unknown` previously showed as underscored identifiers.

## 1.0.0

First Marketplace release. The extension now works in every workspace as soon as it is installed,
with no per-project configuration.

### Added

- **One-click setup for every project.** The hook is installed into Claude Code's user-level
  `~/.claude/settings.json` (honouring `CLAUDE_CONFIG_DIR`), so it applies to every folder on the
  machine. Existing settings and other tools' hooks are preserved, and the original file is backed up
  before the first change. Commands: **Install or Repair Hook** and **Remove Hook**.
- **Four kinds of notification**, each independently toggleable: permission needed, waiting for you,
  turn finished (showing the first line of the reply), and turn stopped early by a rate limit,
  overload, or auth error.
- **Correct window targeting with several windows open.** Every window listens on its own
  automatically-chosen port and publishes the workspace folders it has open; each event is delivered
  to the one window that owns the session's directory.
- `claudeNotifier.suppressWhenFocused` (default on) — stay quiet while the window is focused, since
  the prompt is already visible.
- Status bar item with a quick menu, and a **New Claude Code Terminal** command.
- Warnings in the log when another notification hook competes on the same events, or when
  `disableAllHooks` / `allowManagedHooksOnly` would stop the hook from running.

### Changed

- **The hook is now an `async` `command` hook rather than an `http` hook.** A failed HTTP hook is a
  non-blocking error that Claude Code prints to the transcript as a `hook error` notice, so with VS
  Code closed one would appear on every permission prompt and every turn. An `async` command hook
  reports nothing.
- **Permission notifications come from `Notification:permission_prompt` instead of
  `PermissionRequest`.** `PermissionRequest` fires whenever a tool call needs a decision, including
  calls that permission rules auto-allow without ever asking, so it notified about prompts that were
  never shown.
- The listener replies `204` with an empty body. It previously replied `200 {"ok":true}`, and Claude
  Code validates a 2xx JSON body against the hook output schema — a mismatch is reported as a
  non-blocking error.
- The cooldown is keyed per category and project, so a burst in one project no longer swallows a real
  event in another.
- The shared secret is generated per window and published alongside the port, instead of being read
  out of a hand-written hook in a project's `.claude/settings*.json`.
- `claudeNotifier.port` now defaults to `0` (choose a free port automatically). A pinned port that is
  already taken falls back to an automatic one rather than leaving the window silent.
- `engines.vscode` lowered to `^1.90.0`.

### Removed

- **`node-pty` and the managed-terminal fallback.** It scraped the Claude Code TUI for prompt wording,
  and as a native module it had to match each VS Code build's Electron ABI — it would have failed to
  load for most users and forced per-platform builds. The extension now has no runtime dependencies.
  **Claude Notifier: Start Managed Session** is replaced by **New Claude Code Terminal**, which opens
  an ordinary terminal running `claude`.
- `claudeNotifier.terminalPromptPatterns`, which only configured the removed scanner.
