"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.HOOK_SPECS = exports.HOOK_SCRIPT_NAME = void 0;
exports.claudeConfigDir = claudeConfigDir;
exports.settingsPath = settingsPath;
exports.readSettings = readSettings;
exports.writeSettings = writeSettings;
exports.hookCommand = hookCommand;
exports.installHook = installHook;
exports.removeHook = removeHook;
exports.status = status;
exports.diagnose = diagnose;
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
/**
 * Owns the extension's entries in Claude Code's **user-level** settings file. User level is the
 * point: `~/.claude/settings.json` applies to every project on the machine, so installing once is
 * what makes the extension work in any workspace without per-project setup.
 *
 * Everything here treats the file as someone else's property. Hooks from other tools, unrelated
 * settings and unknown keys are preserved; a file that does not parse is never overwritten.
 */
/** Distinctive enough to identify our own entries by substring, whatever directory they point at. */
exports.HOOK_SCRIPT_NAME = 'claude-notifier-hook.js';
/**
 * `Notification` rather than `PermissionRequest` for permission prompts: `PermissionRequest` fires
 * whenever a tool call needs a decision, including calls that permission rules auto-allow without
 * ever asking, so it notifies about prompts the user never sees. `Notification:permission_prompt`
 * fires when Claude Code actually asks.
 */
exports.HOOK_SPECS = [
    { event: 'Notification', matcher: 'permission_prompt', category: 'permission' },
    {
        event: 'Notification',
        matcher: 'idle_prompt|agent_needs_input|elicitation_dialog|elicitation_url_dialog',
        category: 'waiting'
    },
    { event: 'Notification', matcher: 'agent_completed', category: 'finished' },
    { event: 'Stop', category: 'finished' },
    { event: 'StopFailure', category: 'failure' }
];
function claudeConfigDir() {
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}
function settingsPath() {
    return path.join(claudeConfigDir(), 'settings.json');
}
function readSettings() {
    let raw;
    try {
        raw = fs.readFileSync(settingsPath(), 'utf8');
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            return { ok: true, settings: {}, existed: false };
        }
        return { ok: false, error: `could not read ${settingsPath()}: ${describe(err)}` };
    }
    if (!raw.trim()) {
        return { ok: true, settings: {}, existed: true };
    }
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return { ok: false, error: `${settingsPath()} is not a JSON object.` };
        }
        return { ok: true, settings: parsed, existed: true };
    }
    catch (err) {
        // Bailing out is the whole point: rewriting a file we failed to understand would discard it.
        return { ok: false, error: `${settingsPath()} is not valid JSON (${describe(err)}).` };
    }
}
function describe(err) {
    return err instanceof Error ? err.message : String(err);
}
/**
 * Backs up once and then replaces via a temp file in the same directory, so an interrupted write
 * cannot leave a truncated settings file behind.
 */
function writeSettings(settings) {
    const target = settingsPath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const backup = `${target}.claude-notifier-backup`;
    if (fs.existsSync(target) && !fs.existsSync(backup)) {
        // Kept from the first modification onwards, so the pristine original is always recoverable.
        fs.copyFileSync(target, backup);
    }
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, target);
}
function hookCommand(scriptPath, category) {
    // Quoted for spaces in the storage path. Backslashes are literal inside double quotes in both
    // cmd and sh, so one string works on every platform.
    return `node "${scriptPath}" ${category}`;
}
function isOurHook(hook) {
    if (typeof hook !== 'object' || hook === null) {
        return false;
    }
    const command = hook.command;
    return typeof command === 'string' && command.includes(exports.HOOK_SCRIPT_NAME);
}
/**
 * Identity of an installed entry, used to compare what is on disk against what we would write.
 * Case-folded off Linux because the same directory can be reported with either drive-letter case —
 * VS Code hands out `c:\Users\…` where a hand-edit would say `C:\Users\…` — and treating those as
 * different entries made every activation see a `stale` hook and rewrite Claude Code's settings.
 */
function entryKey(entry) {
    const key = `${entry.event}\u0000${entry.matcher}\u0000${entry.command}`;
    return process.platform === 'linux' ? key : key.toLowerCase();
}
/** Walks the settings file and yields every hook entry belonging to this extension. */
function ourEntries(settings) {
    const hooks = hooksBlock(settings);
    const entries = [];
    for (const event of Object.keys(hooks)) {
        for (const group of asArray(hooks[event])) {
            if (typeof group !== 'object' || group === null) {
                continue;
            }
            const record = group;
            const matcher = typeof record.matcher === 'string' ? record.matcher : '';
            for (const handler of asArray(record.hooks)) {
                if (isOurHook(handler)) {
                    entries.push({
                        event,
                        matcher,
                        command: handler.command
                    });
                }
            }
        }
    }
    return entries;
}
/** The script path out of a `node "<path>" <category>` command. */
function scriptPathOf(command) {
    return /"([^"]*\.js)"/.exec(command)?.[1];
}
function asArray(value) {
    return Array.isArray(value) ? value : [];
}
function hooksBlock(settings) {
    const hooks = settings.hooks;
    return typeof hooks === 'object' && hooks !== null && !Array.isArray(hooks)
        ? hooks
        : {};
}
/**
 * Strips every entry belonging to this extension, collapsing whatever becomes empty. Removing all of
 * them regardless of which directory they point at is what makes install idempotent and lets an
 * upgrade — or a second VS Code install — replace stale entries instead of stacking duplicates.
 *
 * Returns how many were removed.
 */
function pruneOurHooks(settings) {
    const hooks = hooksBlock(settings);
    let removed = 0;
    for (const event of Object.keys(hooks)) {
        const groups = asArray(hooks[event]);
        const keptGroups = [];
        for (const group of groups) {
            if (typeof group !== 'object' || group === null) {
                keptGroups.push(group);
                continue;
            }
            const record = group;
            const handlers = asArray(record.hooks);
            const keptHandlers = handlers.filter(handler => {
                if (isOurHook(handler)) {
                    removed += 1;
                    return false;
                }
                return true;
            });
            if (keptHandlers.length === 0 && handlers.length > 0) {
                continue; // The group existed only for us.
            }
            // Preserves matcher and any keys we do not know about.
            keptGroups.push({ ...record, hooks: keptHandlers });
        }
        if (keptGroups.length === 0) {
            delete hooks[event];
        }
        else {
            hooks[event] = keptGroups;
        }
    }
    if (Object.keys(hooks).length === 0) {
        delete settings.hooks;
    }
    else {
        settings.hooks = hooks;
    }
    return removed;
}
/**
 * Adds our entries alongside anything already configured. Claude Code merges hooks additively across
 * settings levels and deduplicates identical handlers, so appending is safe.
 */
function addOurHooks(settings, scriptPath) {
    const hooks = hooksBlock(settings);
    for (const spec of exports.HOOK_SPECS) {
        const groups = asArray(hooks[spec.event]);
        const handler = {
            type: 'command',
            command: hookCommand(scriptPath, spec.category),
            // The reason this is a command hook at all: async runs in the background and, unlike an
            // http hook that cannot connect, reports nothing to the user when the listener is down.
            async: true,
            timeout: 10
        };
        const group = spec.matcher
            ? { matcher: spec.matcher, hooks: [handler] }
            : { hooks: [handler] };
        hooks[spec.event] = [...groups, group];
    }
    settings.hooks = hooks;
}
/** Installs, repairs or re-points the hook so it matches `scriptPath` exactly. */
function installHook(scriptPath) {
    const read = readSettings();
    if (!read.ok) {
        return { ok: false, detail: read.error, changed: false };
    }
    if (status(read.settings, scriptPath) === 'current') {
        return { ok: true, detail: 'Hook already up to date.', changed: false };
    }
    const settings = read.settings;
    const removed = pruneOurHooks(settings);
    addOurHooks(settings, scriptPath);
    try {
        writeSettings(settings);
    }
    catch (err) {
        return { ok: false, detail: `could not write ${settingsPath()}: ${describe(err)}`, changed: false };
    }
    const verb = removed > 0 ? 'Repaired' : 'Installed';
    return {
        ok: true,
        detail: `${verb} ${exports.HOOK_SPECS.length} hook entries in ${settingsPath()}.`,
        changed: true
    };
}
function removeHook() {
    const read = readSettings();
    if (!read.ok) {
        return { ok: false, detail: read.error, changed: false };
    }
    const settings = read.settings;
    const removed = pruneOurHooks(settings);
    if (removed === 0) {
        return { ok: true, detail: 'No hook entries to remove.', changed: false };
    }
    try {
        writeSettings(settings);
    }
    catch (err) {
        return { ok: false, detail: `could not write ${settingsPath()}: ${describe(err)}`, changed: false };
    }
    return { ok: true, detail: `Removed ${removed} hook entries from ${settingsPath()}.`, changed: true };
}
/**
 * `current` when exactly our expected entries are present, `stale` when entries of ours exist but
 * point elsewhere or no longer cover every event — which is what an extension update or a hand-edit
 * looks like — and `missing` when there are none.
 */
function status(settings, scriptPath) {
    const expected = new Set(exports.HOOK_SPECS.map(spec => entryKey({
        event: spec.event,
        matcher: spec.matcher ?? '',
        command: hookCommand(scriptPath, spec.category)
    })));
    const installed = ourEntries(settings);
    const found = new Set(installed.map(entryKey));
    const ours = installed.length;
    if (ours === 0) {
        return 'missing';
    }
    if (ours !== expected.size) {
        return 'stale';
    }
    for (const key of expected) {
        if (!found.has(key)) {
            return 'stale';
        }
    }
    return 'current';
}
/** Conditions that silently stop the hook from firing, or make it fire twice. */
function diagnose(settings) {
    const warnings = [];
    if (settings.disableAllHooks === true) {
        warnings.push('`disableAllHooks` is true in your Claude Code settings, so no hook will run.');
    }
    if (settings.allowManagedHooksOnly === true) {
        warnings.push('`allowManagedHooksOnly` is true, which blocks user-level hooks like this one.');
    }
    if (Array.isArray(settings.allowedHttpHookUrls)) {
        warnings.push('`allowedHttpHookUrls` is set. It does not affect this extension (the hook is a command hook), but it does restrict other HTTP hooks.');
    }
    // The failure mode with no other symptom. `node` exits with "Cannot find module", and because the
    // entries are `async` Claude Code reports nothing at all — so a hook left pointing into a deleted
    // global-storage directory looks exactly like a working install that never fires.
    const dangling = [...new Set(ourEntries(settings).map(entry => scriptPathOf(entry.command)))].filter((target) => typeof target === 'string' && !fs.existsSync(target));
    for (const target of dangling) {
        warnings.push(`The hook in ${settingsPath()} runs \`${target}\`, which does not exist. Run ` +
            '"Claude Notifier: Install or Repair Hook" to point it at this install.');
    }
    const hooks = hooksBlock(settings);
    const ourEvents = new Set(exports.HOOK_SPECS.map(spec => spec.event));
    // A second notifier on the same events is the usual cause of doubled banners.
    const overlapping = new Set();
    for (const event of Object.keys(hooks)) {
        const relevant = ourEvents.has(event) || event === 'PermissionRequest' || event === 'SubagentStop';
        if (!relevant) {
            continue;
        }
        for (const group of asArray(hooks[event])) {
            if (typeof group !== 'object' || group === null) {
                continue;
            }
            for (const handler of asArray(group.hooks)) {
                if (isOurHook(handler) || typeof handler !== 'object' || handler === null) {
                    continue;
                }
                const record = handler;
                const text = typeof record.command === 'string' ? record.command : typeof record.url === 'string' ? record.url : '';
                if (/notif|toast|alert|bell|ntfy|pushover|telegram|slack/i.test(text)) {
                    overlapping.add(event);
                }
            }
        }
    }
    if (overlapping.size > 0) {
        warnings.push(`Another notification hook is configured on ${[...overlapping].sort().join(', ')} in your ` +
            `Claude Code settings — you may get duplicate notifications. Remove it from ` +
            `${settingsPath()} if you only want this extension's.`);
    }
    return warnings;
}
//# sourceMappingURL=hookConfig.js.map