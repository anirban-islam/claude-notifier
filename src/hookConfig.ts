import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Owns the extension's entries in Claude Code's **user-level** settings file. User level is the
 * point: `~/.claude/settings.json` applies to every project on the machine, so installing once is
 * what makes the extension work in any workspace without per-project setup.
 *
 * Everything here treats the file as someone else's property. Hooks from other tools, unrelated
 * settings and unknown keys are preserved; a file that does not parse is never overwritten.
 */

/** Distinctive enough to identify our own entries by substring, whatever directory they point at. */
export const HOOK_SCRIPT_NAME = 'claude-notifier-hook.js';

/** The four kinds of event the extension notifies about. */
export type Category = 'permission' | 'waiting' | 'finished' | 'failure';

/**
 * Argv token for the auto-approve hook. Deliberately not a `Category`: it answers a permission
 * request instead of notifying about one, and travels a different route on the listener.
 */
export const AUTO_APPROVE_ARG = 'autoApprove';

/** What the hook script is passed as `argv[2]`, which is how one script serves both jobs. */
export type HookArg = Category | typeof AUTO_APPROVE_ARG;

interface HookSpec {
    event: string;
    /** Tested against the event's own type field; omitted means every occurrence of the event. */
    matcher?: string;
    arg: HookArg;
    /**
     * Background hooks cannot contribute a permission decision — Claude Code does not wait for them
     * — so the auto-approve entry is the one hook of ours that has to block. Defaults to true.
     */
    async?: boolean;
    /** Seconds. A hook that hits its timeout is cancelled and renders no decision. */
    timeout?: number;
}

/**
 * `Notification` rather than `PermissionRequest` for permission prompts: `PermissionRequest` fires
 * whenever a tool call needs a decision, including calls that permission rules auto-allow without
 * ever asking, so it notifies about prompts the user never sees. `Notification:permission_prompt`
 * fires when Claude Code actually asks.
 */
export const HOOK_SPECS: readonly HookSpec[] = [
    { event: 'Notification', matcher: 'permission_prompt', arg: 'permission' },
    {
        event: 'Notification',
        matcher: 'idle_prompt|agent_needs_input|elicitation_dialog|elicitation_url_dialog',
        arg: 'waiting'
    },
    { event: 'Notification', matcher: 'agent_completed', arg: 'finished' },
    { event: 'Stop', arg: 'finished' },
    { event: 'StopFailure', arg: 'failure' }
];

/**
 * The auto-approve entry, installed only while auto-accept is armed.
 *
 * Two things make it unlike every other hook here. It is synchronous, because `async` hooks run in
 * the background and so cannot answer a permission request. And it is installed on demand rather
 * than always: a blocking `PreToolUse` hook spawns `node` before *every* tool call, and paying that
 * on a machine where the feature is switched off would slow down all of Claude Code for nothing.
 *
 * Installing on demand is only viable because Claude Code watches its settings file and picks hook
 * edits up mid-session — arming does not require restarting Claude.
 *
 * `matcher: '*'` fires on every tool. Which tools are actually approved is decided at runtime by
 * the extension, so narrowing the allow-list never has to rewrite Claude Code's settings.
 */
export const AUTO_APPROVE_SPEC: HookSpec = {
    event: 'PreToolUse',
    matcher: '*',
    arg: AUTO_APPROVE_ARG,
    async: false,
    // Well under the 10s used elsewhere: this one is in the critical path of every tool call, and a
    // timeout renders no decision, which lands the user back at the ordinary prompt.
    timeout: 5
};

export interface HookOptions {
    /** Include the blocking auto-approve entry. */
    autoApprove?: boolean;
}

/** The entries that should be in the settings file for a given state of the feature toggle. */
export function hookSpecs(options: HookOptions = {}): readonly HookSpec[] {
    return options.autoApprove ? [...HOOK_SPECS, AUTO_APPROVE_SPEC] : HOOK_SPECS;
}

type Settings = Record<string, unknown>;

export function claudeConfigDir(): string {
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

export function settingsPath(): string {
    return path.join(claudeConfigDir(), 'settings.json');
}

export type ReadResult =
    | { ok: true; settings: Settings; existed: boolean }
    | { ok: false; error: string };

export function readSettings(): ReadResult {
    let raw: string;
    try {
        raw = fs.readFileSync(settingsPath(), 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return { ok: true, settings: {}, existed: false };
        }
        return { ok: false, error: `could not read ${settingsPath()}: ${describe(err)}` };
    }

    if (!raw.trim()) {
        return { ok: true, settings: {}, existed: true };
    }

    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return { ok: false, error: `${settingsPath()} is not a JSON object.` };
        }
        return { ok: true, settings: parsed as Settings, existed: true };
    } catch (err) {
        // Bailing out is the whole point: rewriting a file we failed to understand would discard it.
        return { ok: false, error: `${settingsPath()} is not valid JSON (${describe(err)}).` };
    }
}

function describe(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/**
 * Backs up once and then replaces via a temp file in the same directory, so an interrupted write
 * cannot leave a truncated settings file behind.
 */
export function writeSettings(settings: Settings): void {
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

export function hookCommand(scriptPath: string, arg: HookArg): string {
    // Quoted for spaces in the storage path. Backslashes are literal inside double quotes in both
    // cmd and sh, so one string works on every platform.
    return `node "${scriptPath}" ${arg}`;
}

function isOurHook(hook: unknown): boolean {
    if (typeof hook !== 'object' || hook === null) {
        return false;
    }
    const command = (hook as Record<string, unknown>).command;
    return typeof command === 'string' && command.includes(HOOK_SCRIPT_NAME);
}

/** One installed entry of ours, as it appears in the settings file. */
interface OurEntry {
    event: string;
    matcher: string;
    command: string;
}

/**
 * Identity of an installed entry, used to compare what is on disk against what we would write.
 * Case-folded off Linux because the same directory can be reported with either drive-letter case —
 * VS Code hands out `c:\Users\…` where a hand-edit would say `C:\Users\…` — and treating those as
 * different entries made every activation see a `stale` hook and rewrite Claude Code's settings.
 */
function entryKey(entry: OurEntry): string {
    const key = `${entry.event}\u0000${entry.matcher}\u0000${entry.command}`;
    return process.platform === 'linux' ? key : key.toLowerCase();
}

/** Walks the settings file and yields every hook entry belonging to this extension. */
function ourEntries(settings: Settings): OurEntry[] {
    const hooks = hooksBlock(settings);
    const entries: OurEntry[] = [];

    for (const event of Object.keys(hooks)) {
        for (const group of asArray(hooks[event])) {
            if (typeof group !== 'object' || group === null) {
                continue;
            }
            const record = group as Record<string, unknown>;
            const matcher = typeof record.matcher === 'string' ? record.matcher : '';
            for (const handler of asArray(record.hooks)) {
                if (isOurHook(handler)) {
                    entries.push({
                        event,
                        matcher,
                        command: (handler as Record<string, unknown>).command as string
                    });
                }
            }
        }
    }
    return entries;
}

/** The script path out of a `node "<path>" <category>` command. */
function scriptPathOf(command: string): string | undefined {
    return /"([^"]*\.js)"/.exec(command)?.[1];
}

function asArray(value: unknown): unknown[] {
    return Array.isArray(value) ? value : [];
}

function hooksBlock(settings: Settings): Record<string, unknown> {
    const hooks = settings.hooks;
    return typeof hooks === 'object' && hooks !== null && !Array.isArray(hooks)
        ? (hooks as Record<string, unknown>)
        : {};
}

/**
 * Strips every entry belonging to this extension, collapsing whatever becomes empty. Removing all of
 * them regardless of which directory they point at is what makes install idempotent and lets an
 * upgrade — or a second VS Code install — replace stale entries instead of stacking duplicates.
 *
 * Returns how many were removed.
 */
function pruneOurHooks(settings: Settings): number {
    const hooks = hooksBlock(settings);
    let removed = 0;

    for (const event of Object.keys(hooks)) {
        const groups = asArray(hooks[event]);
        const keptGroups: unknown[] = [];

        for (const group of groups) {
            if (typeof group !== 'object' || group === null) {
                keptGroups.push(group);
                continue;
            }
            const record = group as Record<string, unknown>;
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
        } else {
            hooks[event] = keptGroups;
        }
    }

    if (Object.keys(hooks).length === 0) {
        delete settings.hooks;
    } else {
        settings.hooks = hooks;
    }
    return removed;
}

/**
 * Adds our entries alongside anything already configured. Claude Code merges hooks additively across
 * settings levels and deduplicates identical handlers, so appending is safe.
 */
function addOurHooks(settings: Settings, scriptPath: string, options: HookOptions): void {
    const hooks = hooksBlock(settings);

    for (const spec of hookSpecs(options)) {
        const handler: Record<string, unknown> = {
            type: 'command',
            command: hookCommand(scriptPath, spec.arg),
            timeout: spec.timeout ?? 10
        };
        // The reason the notification entries are command hooks at all: async runs in the background
        // and, unlike an http hook that cannot connect, reports nothing to the user when the listener
        // is down. The auto-approve entry sets this false, because a decision has to block.
        if (spec.async !== false) {
            handler.async = true;
        }
        const groups = asArray(hooks[spec.event]);
        const group: Record<string, unknown> = spec.matcher
            ? { matcher: spec.matcher, hooks: [handler] }
            : { hooks: [handler] };
        hooks[spec.event] = [...groups, group];
    }

    settings.hooks = hooks;
}

export interface ApplyResult {
    ok: boolean;
    /** Human-readable outcome for the log. */
    detail: string;
    /** True when the file was actually rewritten. */
    changed: boolean;
}

/** Installs, repairs or re-points the hook so it matches `scriptPath` and `options` exactly. */
export function installHook(scriptPath: string, options: HookOptions = {}): ApplyResult {
    const read = readSettings();
    if (!read.ok) {
        return { ok: false, detail: read.error, changed: false };
    }

    if (status(read.settings, scriptPath, options) === 'current') {
        return { ok: true, detail: 'Hook already up to date.', changed: false };
    }

    const settings = read.settings;
    const removed = pruneOurHooks(settings);
    addOurHooks(settings, scriptPath, options);

    try {
        writeSettings(settings);
    } catch (err) {
        return { ok: false, detail: `could not write ${settingsPath()}: ${describe(err)}`, changed: false };
    }

    const verb = removed > 0 ? 'Repaired' : 'Installed';
    return {
        ok: true,
        detail: `${verb} ${hookSpecs(options).length} hook entries in ${settingsPath()}.`,
        changed: true
    };
}

export function removeHook(): ApplyResult {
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
    } catch (err) {
        return { ok: false, detail: `could not write ${settingsPath()}: ${describe(err)}`, changed: false };
    }
    return { ok: true, detail: `Removed ${removed} hook entries from ${settingsPath()}.`, changed: true };
}

export type HookStatus = 'current' | 'stale' | 'missing';

/**
 * `current` when exactly our expected entries are present, `stale` when entries of ours exist but
 * point elsewhere or no longer cover every event — which is what an extension update, a hand-edit or
 * a change to the auto-accept toggle looks like — and `missing` when there are none.
 *
 * Because `options` decides how many entries are expected, a window that starts up disarmed reports
 * a leftover auto-approve entry as `stale`, and the ordinary repair path prunes it. That is what
 * stops a crash while armed from leaving a blocking hook behind.
 */
export function status(settings: Settings, scriptPath: string, options: HookOptions = {}): HookStatus {
    const expected = new Set(
        hookSpecs(options).map(spec =>
            entryKey({
                event: spec.event,
                matcher: spec.matcher ?? '',
                command: hookCommand(scriptPath, spec.arg)
            })
        )
    );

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
export function diagnose(settings: Settings): string[] {
    const warnings: string[] = [];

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
    const dangling = [...new Set(ourEntries(settings).map(entry => scriptPathOf(entry.command)))].filter(
        (target): target is string => typeof target === 'string' && !fs.existsSync(target)
    );
    for (const target of dangling) {
        warnings.push(
            `The hook in ${settingsPath()} runs \`${target}\`, which does not exist. Run ` +
                '"Claude Notifier: Install or Repair Hook" to point it at this install.'
        );
    }

    const hooks = hooksBlock(settings);
    const ourEvents = new Set(HOOK_SPECS.map(spec => spec.event));
    // A second notifier on the same events is the usual cause of doubled banners.
    const overlapping = new Set<string>();
    for (const event of Object.keys(hooks)) {
        const relevant = ourEvents.has(event) || event === 'PermissionRequest' || event === 'SubagentStop';
        if (!relevant) {
            continue;
        }
        for (const group of asArray(hooks[event])) {
            if (typeof group !== 'object' || group === null) {
                continue;
            }
            for (const handler of asArray((group as Record<string, unknown>).hooks)) {
                if (isOurHook(handler) || typeof handler !== 'object' || handler === null) {
                    continue;
                }
                const record = handler as Record<string, unknown>;
                const text = typeof record.command === 'string' ? record.command : typeof record.url === 'string' ? record.url : '';
                if (/notif|toast|alert|bell|ntfy|pushover|telegram|slack/i.test(text)) {
                    overlapping.add(event);
                }
            }
        }
    }
    if (overlapping.size > 0) {
        warnings.push(
            `Another notification hook is configured on ${[...overlapping].sort().join(', ')} in your ` +
                `Claude Code settings — you may get duplicate notifications. Remove it from ` +
                `${settingsPath()} if you only want this extension's.`
        );
    }

    return warnings;
}
