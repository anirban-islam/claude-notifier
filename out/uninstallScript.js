"use strict";
/**
 * Run by VS Code when the extension is uninstalled, via the `vscode:uninstall` script in
 * package.json. Its only job is to take this extension's entries out of Claude Code's user settings.
 *
 * Without it, uninstalling leaves `~/.claude/settings.json` pointing `node` at a script inside the
 * global-storage directory VS Code has just deleted. Those entries are `async` command hooks, so
 * Claude Code reports nothing when they fail: every permission prompt and every turn quietly runs a
 * command that dies with `Cannot find module`, for as long as the entries stay in the file. A hook
 * that has stopped notifying is indistinguishable from one that was never installed — which is why
 * this cleanup, not a diagnostic, is the fix.
 *
 * Removal is by script name rather than by path, so entries left behind by an older install whose
 * storage directory is already gone are cleared too. The trade-off: on a machine running two VS Code
 * installs, uninstalling one removes the other's entries as well, and the survivor needs
 * "Claude Notifier: Install or Repair Hook" run once to put them back. That matches how install
 * already behaves — it re-points every entry of ours at the install doing the installing.
 *
 * Imports nothing from `vscode`: this runs as a plain Node process with no extension host.
 */
Object.defineProperty(exports, "__esModule", { value: true });
const hookConfig_1 = require("./hookConfig");
try {
    (0, hookConfig_1.removeHook)();
}
catch {
    // An uninstall must not fail, and there is no user-visible surface here to report to in any case.
    // A settings file that cannot be read or written keeps its entries; the diagnostic in
    // `diagnose()` reports them if the extension is ever installed again.
}
//# sourceMappingURL=uninstallScript.js.map