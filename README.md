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
<img width="1868" height="560" alt="image_a3f94811" src="https://github.com/user-attachments/assets/2f1de5f4-3019-4a09-a57c-493b2891cfb5" />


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

## Contribution Overview

| Area | What contributors work on | Typical tasks |
| --- | --- | --- |
| Hook management | Keeps Claude Code configured for notifications | install, repair, remove hook logic |
| Notification delivery | Shows OS and editor alerts at the right times | permission, waiting, finished, failure events |
| Auto-accept safety | Filters which tools can be approved automatically | allow-lists, deny regex validation, expiry logic |
| Terminal targeting | Connects events to the correct VS Code window | workspace matching and focus terminal behavior |
| Quality and release | Keeps the extension reliable and publishable | tests, linting, packaging, versioning |

```mermaid
flowchart LR
    A[Contributor] --> B[Open issue or feature request]
    B --> C[Implement change]
    C --> D[Run tests and lint]
    D --> E{Checks pass?}
    E -- No --> F[Fix issues]
    F --> D
    E -- Yes --> G[Open pull request]
    G --> H[Review and merge]
    H --> I[Release to users]
```

## Contributing

Contributions are welcome. If you want to help:

1. Open an issue for a bug or feature idea.
2. Create a branch for your change.
3. Keep the extension behavior focused and safe.
4. Run the project checks before opening a PR.
5. Share a clear summary of what changed and why.

## License

MIT
