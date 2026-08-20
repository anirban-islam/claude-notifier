<<<<<<< HEAD
# Claude Code Notifier

Claude Code stops and waits for you — for a permission decision, for an answer, or because it
finished. If you have tabbed away, you find out minutes later.

This extension tells you the moment it happens, with a native OS banner that shows up whether or not
VS Code is focused, plus an in-editor toast with a **Focus Terminal** button.

**Install it, click *Install Hook* once, and every Claude Code session in every folder on your
machine notifies you.** There is nothing to configure per project.

## What you get notified about

| | When |
| --- | --- |
| **Needs permission** | Claude Code is asking to run a tool and is blocked on your answer |
| **Waiting for you** | The session is idle expecting input, or an agent or MCP server needs an answer |
| **Finished** | The turn is complete — the banner shows the first line of the reply |
| **Stopped** | The turn ended early: rate limited, overloaded, an auth or billing problem |

Each one can be turned off on its own in settings.

By default notifications are **skipped while the VS Code window has focus**, since you can already
see the prompt. Turn off `claudeNotifier.suppressWhenFocused` if you want them regardless.

## Setup

1. Install the extension.
2. Accept the prompt on first launch, or run **Claude Notifier: Install or Repair Hook** from the
   Command Palette.

That adds a small hook to `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`). Because
this is Claude Code's *user-level* settings file, it applies to every project — you never repeat this
step for a new repo.

Your existing settings and any hooks from other tools are preserved, and the original file is copied
to `settings.json.claude-notifier-backup` before the first change. To undo everything, run
**Claude Notifier: Remove Hook**.

Requires **Node.js on your `PATH`** — the hook is a small Node script. Run
**Claude Notifier: Send Test Notification** to confirm banners reach you.

## Several windows open at once

Each VS Code window listens on its own automatically-chosen loopback port and publishes the
workspace folders it has open. When an event arrives, it is delivered to the **one** window that owns
the project the session is running in, so the toast and the *Focus Terminal* button always belong to
the right project. A session in a folder no window has open still notifies, in a single window.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `claudeNotifier.manageHook` | `true` | Keep the hook installed and repaired automatically |
| `claudeNotifier.notify.permission` | `true` | Notify on permission prompts |
| `claudeNotifier.notify.waiting` | `true` | Notify when idle or an agent needs input |
| `claudeNotifier.notify.finished` | `true` | Notify when a turn completes |
| `claudeNotifier.notify.failure` | `true` | Notify on rate limits and errors |
| `claudeNotifier.suppressWhenFocused` | `true` | Stay quiet while this window is focused |
| `claudeNotifier.osNotifications` | `true` | Native OS banner |
| `claudeNotifier.editorNotifications` | `true` | In-editor toast |
| `claudeNotifier.showStatusBarItem` | `true` | Status bar item and menu |
| `claudeNotifier.cooldownMs` | `1500` | Collapse repeats of the same event from the same project |
| `claudeNotifier.port` | `0` | Advanced: pin a port instead of choosing one automatically |

## How it works

Claude Code fires hooks on events like `Notification`, `Stop` and `StopFailure`. The extension
registers a `command` hook with `"async": true` that runs a bundled Node script; the script POSTs the
event to the matching window's loopback listener and exits silently.

An `async` command hook is used rather than the simpler `http` hook type on purpose. A failed HTTP
hook is a non-blocking error, which Claude Code prints to the transcript as a `hook error` notice —
so with VS Code closed you would see one on every permission prompt and every turn. An `async`
command hook reports nothing, so the notifier is invisible when it is not running.

Requests are accepted only on `127.0.0.1`, must carry a per-window secret that never leaves your
machine, and anything carrying browser fetch-metadata headers is refused outright.

The extension has **no runtime dependencies** and no native modules.

## Troubleshooting

Run **Claude Notifier: Show Log** — it records the port, the hook state, and warnings such as
another notification hook competing on the same events.

**No notifications at all.** Check the status bar item: `$(bell-slash)` means the hook is not
installed, and `$(warning)` means it is installed but broken — most often pointing at a hook script
that is no longer on disk, which the log names. **Claude Notifier: Install or Repair Hook** fixes
both. Confirm `node --version` works in a fresh terminal. In Claude Code, `/hooks` shows what is
registered.

Note that notifications are suppressed while the VS Code window is focused, since the prompt is
already on screen — switch to another app to see one, turn off
`claudeNotifier.suppressWhenFocused`, or use **Send Test Notification**, which ignores every filter.

**Duplicate notifications.** Another notifier is hooked on the same events. The log names the
overlapping events; remove the other hook from `~/.claude/settings.json`.

**Nothing on Linux.** The OS banner uses `notify-send`, from `libnotify-bin`.

**Uninstalling** removes the hook from your Claude Code settings automatically, so no project is left
running a hook script that has been deleted along with the extension. **Claude Notifier: Remove Hook**
does the same thing without uninstalling. If the entries ever do survive — a settings file that cannot
be written, or an extension folder deleted by hand — they are inert rather than dangerous: the script
is gone, and an `async` hook whose command fails reports nothing.

## Publishing your own build

```sh
npm install
npm run package:vsix        # produces claude-notifier-<version>.vsix
npm run publish:marketplace # needs a publisher ID and an Azure DevOps PAT
```

The `publisher` field in `package.json` must match a publisher ID you own at
[marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage), and publishing
needs a Personal Access Token with the **Marketplace → Manage** scope.

## License

MIT
=======
# claude-notifier
>>>>>>> ed77eab7fb615f6fd0bdb3a797cd419be14af066
