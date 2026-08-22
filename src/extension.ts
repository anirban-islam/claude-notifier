import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { createNotifyServer, NotifyRequest, NotifyServer, DecideRequest, Decision } from './server';
import { osNotify } from './notify';
import { Category, HOOK_SCRIPT_NAME } from './hookConfig';
import * as hookConfig from './hookConfig';
import * as listeners from './listeners';
import * as autoAccept from './autoAccept';

/** Where onboarding state lives, so the first-run prompt is asked at most once. */
const ONBOARDING_KEY = 'claudeNotifier.onboarding';
type Onboarding = 'installed' | 'declined' | 'never';

/** Set once the risk of unattended approval has been put to the user. */
const AUTO_ACCEPT_CONSENT_KEY = 'claudeNotifier.autoAcceptConsent';

let output: vscode.OutputChannel;
let notifyServer: NotifyServer | undefined;
let statusItem: vscode.StatusBarItem | undefined;
let heartbeat: ReturnType<typeof setInterval> | undefined;
let extensionContext: vscode.ExtensionContext | undefined;

/**
 * Whether this window is currently answering permission prompts on the user's behalf.
 *
 * Deliberately not persisted. A mode that approves tool calls unattended should start every window
 * off, so a forgotten toggle cannot come back with the window that reloads.
 */
let autoAcceptArmed = false;
let autoAcceptExpiry: ReturnType<typeof setTimeout> | undefined;
/** Approvals granted since arming, shown in the status bar tooltip. */
let autoAcceptCount = 0;

/** Identifies this window's registry file for its lifetime. */
const listenerId = crypto.randomUUID();
/** Per-window secret. Published in the registry rather than written into settings.json. */
const token = crypto.randomBytes(24).toString('hex');

let storageDir = '';
let scriptPath = '';
/** Where `dist/hook.js` lives inside this install, i.e. what `scriptPath` is copied from. */
let hookSource = '';
/** Cooldown bookkeeping, keyed by category and project so one project cannot mute another. */
const lastNotified = new Map<string, number>();

function log(message: string): void {
    output.appendLine(`[${new Date().toISOString()}] ${message}`);
}

interface Config {
    port: number;
    manageHook: boolean;
    osNotifications: boolean;
    editorNotifications: boolean;
    suppressWhenFocused: boolean;
    showStatusBarItem: boolean;
    cooldownMs: number;
    enabled: Record<Category, boolean>;
    autoAccept: {
        /** Tool names that may be approved, or `*` for every tool. */
        tools: string[];
        /** Regular expressions that veto an approval, matched case-insensitively. */
        deny: string[];
        /** Minutes before arming lapses on its own. 0 disables the expiry. */
        expireMinutes: number;
    };
}

function readConfig(): Config {
    const config = vscode.workspace.getConfiguration('claudeNotifier');
    return {
        port: config.get<number>('port', 0),
        manageHook: config.get<boolean>('manageHook', true),
        osNotifications: config.get<boolean>('osNotifications', true),
        editorNotifications: config.get<boolean>('editorNotifications', true),
        suppressWhenFocused: config.get<boolean>('suppressWhenFocused', true),
        showStatusBarItem: config.get<boolean>('showStatusBarItem', true),
        cooldownMs: config.get<number>('cooldownMs', 1500),
        enabled: {
            permission: config.get<boolean>('notify.permission', true),
            waiting: config.get<boolean>('notify.waiting', true),
            finished: config.get<boolean>('notify.finished', true),
            failure: config.get<boolean>('notify.failure', true)
        },
        autoAccept: {
            tools: config.get<string[]>('autoAccept.tools', ['*']),
            deny: config.get<string[]>('autoAccept.deny', []),
            expireMinutes: config.get<number>('autoAccept.expireMinutes', 0)
        }
    };
}

// ---------------------------------------------------------------------------- notification content

function workspaceFolderPaths(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
}

/** One line, trimmed to something a toast can actually show. */
function summarize(text: string | undefined, limit = 120): string | undefined {
    if (!text) {
        return undefined;
    }
    const flat = text.replace(/\s+/g, ' ').trim();
    if (!flat) {
        return undefined;
    }
    return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

function prettyReason(reason: string | undefined): string | undefined {
    switch (reason) {
        case 'rate_limit':
            return 'Rate limited';
        case 'overloaded':
            return 'The API is overloaded';
        case 'authentication_failed':
            return 'Authentication failed';
        case 'oauth_org_not_allowed':
            return 'Your organisation does not allow this login';
        case 'billing_error':
            return 'Billing problem';
        case 'invalid_request':
            return 'The request was rejected as invalid';
        case 'model_not_found':
            return 'That model is not available';
        case 'max_output_tokens':
            return 'Hit the output token limit';
        case 'server_error':
            return 'Server error';
        case 'unknown':
            return 'The turn ended early';
        case undefined:
            return undefined;
        default:
            return reason.replace(/_/g, ' ');
    }
}

function describe(request: NotifyRequest): { title: string; body: string; urgent: boolean } {
    const fallback = vscode.workspace.workspaceFolders?.[0]?.name ?? 'Claude Code';
    const label = request.cwd ? path.basename(request.cwd) : fallback;

    switch (request.category) {
        case 'waiting':
            return {
                title: 'Claude Code is waiting for you',
                body: `${summarize(request.message) ?? 'Waiting for your input'} — ${label}`,
                urgent: true
            };
        case 'finished':
            return {
                title: 'Claude Code finished',
                body: `${summarize(request.lastAssistantMessage) ?? summarize(request.message) ?? 'The turn is complete'} — ${label}`,
                urgent: false
            };
        case 'failure':
            return {
                title: 'Claude Code stopped',
                body: `${prettyReason(request.reason) ?? summarize(request.message) ?? 'The turn ended early'} — ${label}`,
                urgent: true
            };
        default: {
            const detail =
                summarize(request.message) ??
                (request.toolName ? `${request.toolName} is waiting for approval` : 'Waiting for your approval');
            return { title: 'Claude Code needs permission', body: `${detail} — ${label}`, urgent: true };
        }
    }
}

function handleNotify(request: NotifyRequest, config: Config): void {
    if (!config.enabled[request.category]) {
        log(`Ignoring a ${request.category} event; that category is turned off.`);
        return;
    }

    // The point of the extension is to reach you when you are elsewhere. A focused window already
    // shows the prompt, and Stop fires on every turn, so notifying then is pure noise.
    if (config.suppressWhenFocused && vscode.window.state.focused) {
        log(`Suppressed a ${request.category} event because this window is focused.`);
        return;
    }

    const key = `${request.category}:${request.cwd ?? ''}`;
    const now = Date.now();
    const previous = lastNotified.get(key) ?? 0;
    if (now - previous < config.cooldownMs) {
        log(`Suppressed a ${request.category} event within the ${config.cooldownMs}ms cooldown.`);
        return;
    }
    lastNotified.set(key, now);

    const { title, body, urgent } = describe(request);
    log(`Notifying: ${body} (category=${request.category}, event=${request.event ?? 'n/a'})`);

    if (config.osNotifications) {
        osNotify({ title, body, urgent }, log);
    }

    if (config.editorNotifications) {
        void vscode.window.showInformationMessage(`${title}: ${body}`, 'Focus Terminal').then(selection => {
            if (selection === 'Focus Terminal') {
                void vscode.commands.executeCommand('workbench.action.terminal.focus');
            }
        });
    }
}

// ----------------------------------------------------------------------------------- auto-accept

/**
 * Answering permission prompts is a different job from reporting them, and it fails in a different
 * direction: a notification that does not arrive is an annoyance, while an approval that should not
 * have been given can be unrecoverable. The decision itself therefore lives in `autoAccept.ts` as a
 * pure function over plain data, so it can be tested directly; what belongs here is the window state
 * wrapped around it — the armed flag, and the log that is the only record an approval ever happened.
 */

function decideAutoApprove(request: DecideRequest, config: Config): Decision {
    return autoAccept.decide(request, {
        armed: autoAcceptArmed,
        tools: config.autoAccept.tools,
        deny: config.autoAccept.deny
    });
}

/**
 * Decides and logs. The log is the only record that an approval happened at all — the prompt it
 * answers is never shown — so every allowed call is written down with what it was going to run.
 */
function handleDecide(request: DecideRequest, config: Config): Decision {
    const decision = decideAutoApprove(request, config);
    const label = request.toolName ?? 'a tool';
    const detail = summarize(autoAccept.describeCall(request), 160);

    if (decision.allow) {
        autoAcceptCount += 1;
        log(`Auto-approved ${label}${detail ? `: ${detail}` : ''}`);
        updateStatusItem();
    } else if (autoAcceptArmed) {
        // Only while armed: otherwise this would add a line for every tool call of every session.
        log(`Refused to auto-approve ${label}${detail ? `: ${detail}` : ''} — ${decision.reason}`);
    }
    return decision;
}

/**
 * True when the shared `PreToolUse` entry belongs in Claude Code's settings — which is whenever any
 * live window wants it, not just this one. Without the peer check, opening a second window would
 * prune the entry the first one is relying on.
 */
function autoApproveWanted(): boolean {
    if (autoAcceptArmed) {
        return true;
    }
    try {
        return listeners.othersArmed(listeners.readListeners(storageDir), listenerId, Date.now());
    } catch {
        return false;
    }
}

function hookOptions(): hookConfig.HookOptions {
    return { autoApprove: autoApproveWanted() };
}

/** Asked once per machine, before the first unattended approval rather than after it. */
async function confirmFirstArm(): Promise<boolean> {
    const context = extensionContext;
    if (!context || context.globalState.get<boolean>(AUTO_ACCEPT_CONSENT_KEY) === true) {
        return true;
    }

    const choice = await vscode.window.showWarningMessage(
        'Auto-accept answers Claude Code’s permission prompts for you, without showing them. ' +
            'Calls matching claudeNotifier.autoAccept.deny are still refused, but everything else runs unattended.',
        { modal: true },
        'Arm Auto-Accept'
    );
    if (choice !== 'Arm Auto-Accept') {
        return false;
    }
    await context.globalState.update(AUTO_ACCEPT_CONSENT_KEY, true);
    return true;
}

function scheduleAutoAcceptExpiry(config: Config): void {
    if (autoAcceptExpiry) {
        clearTimeout(autoAcceptExpiry);
        autoAcceptExpiry = undefined;
    }
    const minutes = config.autoAccept.expireMinutes;
    if (!autoAcceptArmed || minutes <= 0) {
        return;
    }
    autoAcceptExpiry = setTimeout(() => {
        log(`Auto-accept expired after ${minutes} minute(s) and is now off.`);
        void setAutoAccept(false);
    }, minutes * 60_000);
}

/**
 * Arms or disarms, and brings Claude Code's settings into line. Returns whether the state changed.
 *
 * The blocking `PreToolUse` entry is installed only while it is wanted, because it spawns `node`
 * ahead of every tool call — a cost worth paying while the feature is in use and not otherwise.
 */
async function setAutoAccept(next: boolean): Promise<boolean> {
    if (next === autoAcceptArmed) {
        return false;
    }
    if (next && !(await confirmFirstArm())) {
        return false;
    }

    const config = readConfig();
    const previous = autoAcceptArmed;
    autoAcceptArmed = next;
    // Published before the settings edit so a peer window computing `autoApproveWanted` cannot
    // observe the new hook entry while still believing nobody wants it.
    publish();

    if (config.manageHook) {
        const result = hookConfig.installHook(scriptPath, hookOptions());
        if (!result.ok) {
            autoAcceptArmed = previous;
            publish();
            log(`Could not ${next ? 'arm' : 'disarm'} auto-accept: ${result.detail}`);
            void vscode.window
                .showErrorMessage(`Claude Notifier could not update Claude Code's settings: ${result.detail}`, 'Show Log')
                .then(choice => {
                    if (choice === 'Show Log') {
                        output.show();
                    }
                });
            updateStatusItem();
            return false;
        }
        if (result.changed) {
            log(result.detail);
        }
    } else if (next) {
        void vscode.window
            .showWarningMessage(
                'Auto-accept is armed, but claudeNotifier.manageHook is off, so the PreToolUse hook was not added to ' +
                    'your Claude Code settings. Nothing will be approved until that hook exists.',
                'Show Log'
            )
            .then(choice => {
                if (choice === 'Show Log') {
                    output.show();
                }
            });
    }

    if (next) {
        autoAcceptCount = 0;
        log('Auto-accept armed.');
    } else {
        log(`Auto-accept off after approving ${autoAcceptCount} call(s).`);
    }

    scheduleAutoAcceptExpiry(config);
    updateStatusItem();
    return true;
}

// ------------------------------------------------------------------------------- listener registry

function publish(): void {
    if (!notifyServer) {
        return;
    }
    try {
        listeners.publishListener(storageDir, {
            id: listenerId,
            port: notifyServer.port,
            token,
            folders: workspaceFolderPaths(),
            autoAccept: autoAcceptArmed,
            updatedAt: Date.now()
        });
    } catch (err) {
        log(`Could not publish this window to the listener registry: ${describeError(err)}`);
    }
}

function describeError(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

async function startListening(config: Config): Promise<void> {
    try {
        notifyServer = await createNotifyServer({
            port: config.port,
            token: () => token,
            onNotify: request => handleNotify(request, readConfig()),
            onDecide: request => handleDecide(request, readConfig()),
            log
        });
        publish();
    } catch (err) {
        notifyServer = undefined;
        log(`Could not start the listener: ${describeError(err)}`);
    }
    updateStatusItem();
}

function stopListening(): void {
    notifyServer?.server.close();
    notifyServer = undefined;
    listeners.unpublishListener(storageDir, listenerId);
}

// ------------------------------------------------------------------------------- hook installation

/**
 * The hook command has to survive extension updates, so the script is copied into global storage —
 * a path keyed by extension id, not version — instead of being run from the versioned install
 * directory, whose name changes on every update and would leave the hook pointing at nothing.
 */
function syncHookScript(): boolean {
    try {
        const contents = fs.readFileSync(hookSource);
        fs.mkdirSync(storageDir, { recursive: true });
        let identical = false;
        try {
            identical = fs.readFileSync(scriptPath).equals(contents);
        } catch {
            // Not there yet.
        }
        if (!identical) {
            fs.writeFileSync(scriptPath, contents);
            log(`Wrote the hook script to ${scriptPath}.`);
        }
        return true;
    } catch (err) {
        log(`Could not install the hook script from ${hookSource}: ${describeError(err)}`);
        return false;
    }
}

function hasNode(): Promise<boolean> {
    return new Promise(resolve => {
        execFile('node', ['--version'], { timeout: 5000, windowsHide: true }, err => resolve(!err));
    });
}

/** Reports the current state of our entries in Claude Code's user settings. */
function hookStatus(): hookConfig.HookStatus | 'error' {
    const read = hookConfig.readSettings();
    return read.ok ? hookConfig.status(read.settings, scriptPath, hookOptions()) : 'error';
}

function reportDiagnostics(): void {
    const read = hookConfig.readSettings();
    if (!read.ok) {
        return;
    }
    for (const warning of hookConfig.diagnose(read.settings)) {
        log(`Warning: ${warning}`);
    }
}

async function install(interactive: boolean): Promise<boolean> {
    if (!(await hasNode())) {
        const message =
            'Claude Notifier needs `node` on your PATH to run its Claude Code hook, and could not find it.';
        log(`${message} Install Node.js, or add it to PATH, then run "Claude Notifier: Install or Repair Hook".`);
        if (interactive) {
            void vscode.window.showErrorMessage(message, 'Show Log').then(choice => {
                if (choice === 'Show Log') {
                    output.show();
                }
            });
        }
        return false;
    }

    // Repairing has to cover a missing script and not just missing settings entries: the entries can
    // name exactly the right path while nothing is there to run.
    if (!syncHookScript()) {
        if (interactive) {
            void vscode.window
                .showErrorMessage('Claude Notifier could not write its hook script. See the log for details.', 'Show Log')
                .then(choice => {
                    if (choice === 'Show Log') {
                        output.show();
                    }
                });
        }
        return false;
    }

    const result = hookConfig.installHook(scriptPath, hookOptions());
    log(result.ok ? result.detail : `Hook install failed: ${result.detail}`);

    if (!result.ok) {
        if (interactive) {
            void vscode.window
                .showErrorMessage(`Claude Notifier could not update Claude Code's settings: ${result.detail}`, 'Show Log')
                .then(choice => {
                    if (choice === 'Show Log') {
                        output.show();
                    }
                });
        }
        return false;
    }

    reportDiagnostics();
    updateStatusItem();
    return true;
}

/**
 * Asked at most once per machine. Editing `~/.claude/settings.json` affects every project, so it is
 * a decision to put to the user rather than something to do silently on first launch.
 */
async function onboard(context: vscode.ExtensionContext): Promise<void> {
    const state = context.globalState.get<Onboarding>(ONBOARDING_KEY);
    if (state === 'never') {
        return;
    }

    const choice = await vscode.window.showInformationMessage(
        'Claude Notifier can add a hook to your Claude Code settings so every project notifies you when Claude needs permission or finishes. This edits ~/.claude/settings.json.',
        'Install Hook',
        'Not Now',
        "Don't Ask Again"
    );

    if (choice === 'Install Hook') {
        if (await install(true)) {
            await context.globalState.update(ONBOARDING_KEY, 'installed');
            void vscode.window.showInformationMessage(
                'Claude Notifier is set up. Every Claude Code session on this machine will now notify you.'
            );
        }
    } else if (choice === "Don't Ask Again") {
        await context.globalState.update(ONBOARDING_KEY, 'never');
    }
}

// --------------------------------------------------------------------------------------- status bar

function updateStatusItem(): void {
    if (!statusItem) {
        return;
    }

    // Armed auto-accept takes over the item, warning colour and all. It is a mode that acts on the
    // user's behalf with no other visible trace, so while it is on it is the thing worth saying.
    if (autoAcceptArmed) {
        statusItem.text = '$(zap) Claude: Auto-Accept';
        statusItem.tooltip =
            `Claude Notifier is approving Claude Code's permission prompts automatically` +
            `${autoAcceptCount > 0 ? ` — ${autoAcceptCount} so far` : ''}. Click for options.`;
        statusItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        return;
    }
    statusItem.backgroundColor = undefined;

    if (!notifyServer) {
        statusItem.text = '$(warning) Claude';
        statusItem.tooltip = 'Claude Notifier: the listener could not start. Click for options.';
        return;
    }

    const state = hookStatus();
    if (state === 'error') {
        statusItem.text = '$(warning) Claude';
        statusItem.tooltip = 'Claude Notifier: Claude Code settings could not be read. Click for options.';
    } else if (state !== 'current') {
        statusItem.text = '$(bell-slash) Claude';
        statusItem.tooltip = 'Claude Notifier: the Claude Code hook is not installed. Click to install it.';
    } else if (!fs.existsSync(scriptPath)) {
        // Settings name the right path, but nothing is there to run — the one broken state that would
        // otherwise look exactly like a healthy install.
        statusItem.text = '$(warning) Claude';
        statusItem.tooltip = 'Claude Notifier: the hook script is missing. Click to repair it.';
    } else {
        statusItem.text = '$(bell) Claude';
        statusItem.tooltip = `Claude Notifier is active on port ${notifyServer.port}. Click for options.`;
    }
}

async function showMenu(): Promise<void> {
    const state = hookStatus();
    const items: (vscode.QuickPickItem & { run: () => unknown })[] = [
        {
            label: autoAcceptArmed ? '$(circle-slash) Turn Off Auto-Accept' : '$(zap) Turn On Auto-Accept',
            description: autoAcceptArmed
                ? `Approving prompts automatically — ${autoAcceptCount} so far`
                : 'Answer permission prompts automatically',
            run: () => vscode.commands.executeCommand('claude-notifier.toggleAutoAccept')
        },
        {
            label: '$(bell) Send Test Notification',
            description: 'Check that banners reach you',
            run: () => vscode.commands.executeCommand('claude-notifier.test')
        },
        {
            label: state === 'current' ? '$(sync) Reinstall Hook' : '$(cloud-download) Install Hook',
            description: `${state === 'current' ? 'Already installed' : 'Not installed'} — ${hookConfig.settingsPath()}`,
            run: () => vscode.commands.executeCommand('claude-notifier.setup')
        },
        {
            label: '$(terminal) New Claude Code Terminal',
            run: () => vscode.commands.executeCommand('claude-notifier.newTerminal')
        },
        {
            label: '$(gear) Settings',
            run: () => vscode.commands.executeCommand('workbench.action.openSettings', 'claudeNotifier')
        },
        {
            label: '$(output) Show Log',
            run: () => vscode.commands.executeCommand('claude-notifier.showLog')
        },
        {
            label: '$(trash) Remove Hook',
            description: 'Stop notifications for every project',
            run: () => vscode.commands.executeCommand('claude-notifier.removeHook')
        }
    ];

    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Claude Notifier' });
    await picked?.run();
}

// ----------------------------------------------------------------------------------------- lifecycle

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    output = vscode.window.createOutputChannel('Claude Notifier');
    context.subscriptions.push(output);

    storageDir = context.globalStorageUri.fsPath;
    scriptPath = path.join(storageDir, HOOK_SCRIPT_NAME);
    hookSource = path.join(context.extensionUri.fsPath, 'dist', 'hook.js');
    extensionContext = context;
    log(`Claude Notifier ${context.extension.packageJSON.version ?? ''} activated.`);

    const config = readConfig();

    statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    statusItem.command = 'claude-notifier.showMenu';
    statusItem.name = 'Claude Notifier';
    context.subscriptions.push(statusItem);
    if (config.showStatusBarItem) {
        statusItem.show();
    }

    const scriptReady = syncHookScript();
    await startListening(config);

    listeners.pruneStaleListeners(storageDir, listenerId, Date.now());
    heartbeat = setInterval(() => {
        publish();
        listeners.pruneStaleListeners(storageDir, listenerId, Date.now());
        // The hook is a path on disk, and the hook process is the only thing that reads it — so if
        // anything removes the script mid-session (a disk cleaner, a half-finished update, a synced
        // AppData directory) every event fails silently until the window is reloaded. Restoring it
        // here costs one `existsSync` per heartbeat.
        if (!fs.existsSync(scriptPath)) {
            log('The hook script has gone missing; restoring it.');
            syncHookScript();
            updateStatusItem();
        }
        // Also how the blocking auto-approve entry gets cleaned up after a window that was armed when
        // it was killed: once its registry entry goes stale, nobody wants the entry any more and this
        // notices the mismatch and prunes it.
        if (readConfig().manageHook && hookStatus() === 'stale') {
            log('The installed hook no longer matches what this machine needs; repairing it.');
            void install(false);
        }
        updateStatusItem();
    }, listeners.HEARTBEAT_MS);
    context.subscriptions.push({ dispose: () => clearInterval(heartbeat) });

    if (scriptReady && config.manageHook) {
        const state = hookStatus();
        if (state === 'stale') {
            // An update moved the script, or someone edited the file: fix it without a prompt, since
            // the user already consented to the hook existing.
            log('The installed hook is out of date; repairing it.');
            await install(false);
        } else if (state === 'missing') {
            void onboard(context);
        }
    }
    // Unconditionally, and not only after an install: a hook pointing at a script that no longer
    // exists, a competing notifier, or `disableAllHooks` are all states the log should name on every
    // start, since each one leaves the extension silent with nothing else to show for it.
    reportDiagnostics();
    updateStatusItem();

    context.subscriptions.push(
        vscode.commands.registerCommand('claude-notifier.setup', async () => {
            if (await install(true)) {
                await context.globalState.update(ONBOARDING_KEY, 'installed');
                void vscode.window.showInformationMessage(
                    `Claude Notifier hook installed in ${hookConfig.settingsPath()}.`
                );
            }
        }),

        vscode.commands.registerCommand('claude-notifier.removeHook', async () => {
            const confirmed = await vscode.window.showWarningMessage(
                'Remove the Claude Notifier hook from your Claude Code settings? No project will notify you until you reinstall it.',
                { modal: true },
                'Remove'
            );
            if (confirmed !== 'Remove') {
                return;
            }
            const result = hookConfig.removeHook();
            log(result.ok ? result.detail : `Hook removal failed: ${result.detail}`);
            // So activation does not immediately offer to install it again.
            await context.globalState.update(ONBOARDING_KEY, 'never');
            updateStatusItem();
            void (result.ok
                ? vscode.window.showInformationMessage(result.detail)
                : vscode.window.showErrorMessage(`Claude Notifier: ${result.detail}`));
        }),

        vscode.commands.registerCommand('claude-notifier.test', async () => {
            const categories: Category[] = ['permission', 'waiting', 'finished', 'failure'];
            const picked = await vscode.window.showQuickPick(
                categories.map(category => ({ label: category })),
                { placeHolder: 'Which kind of notification should be tested?' }
            );
            if (!picked) {
                return;
            }
            const category = picked.label as Category;
            // A test must always show something, so it bypasses the cooldown, the focus check and
            // the per-category toggle.
            lastNotified.delete(`${category}:${workspaceFolderPaths()[0] ?? ''}`);
            const config = readConfig();
            config.enabled[category] = true;
            config.suppressWhenFocused = false;
            handleNotify(
                {
                    category,
                    event: 'Test',
                    toolName: 'Bash',
                    message: 'This is a test notification from Claude Notifier',
                    lastAssistantMessage: 'This is a test notification from Claude Notifier',
                    reason: 'rate_limit',
                    cwd: workspaceFolderPaths()[0]
                },
                config
            );
        }),

        vscode.commands.registerCommand('claude-notifier.newTerminal', () => {
            const terminal = vscode.window.createTerminal({
                name: 'Claude Code',
                iconPath: new vscode.ThemeIcon('sparkle')
            });
            terminal.show();
            terminal.sendText('claude');
        }),

        vscode.commands.registerCommand('claude-notifier.toggleAutoAccept', async () => {
            const target = !autoAcceptArmed;
            if (!(await setAutoAccept(target))) {
                return;
            }
            if (target) {
                const config = readConfig();
                const limits: string[] = [];
                if (!config.autoAccept.tools.includes('*')) {
                    limits.push(config.autoAccept.tools.join(', '));
                }
                if (config.autoAccept.expireMinutes > 0) {
                    limits.push(`off again in ${config.autoAccept.expireMinutes} min`);
                }
                void vscode.window.showInformationMessage(
                    `Claude Code permission prompts will be approved automatically${limits.length ? ` (${limits.join('; ')})` : ''}.`
                );
            } else {
                void vscode.window.showInformationMessage('Auto-accept is off; Claude Code will ask you again.');
            }
        }),

        vscode.commands.registerCommand('claude-notifier.showMenu', showMenu),
        vscode.commands.registerCommand('claude-notifier.showLog', () => output.show())
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(async event => {
            if (event.affectsConfiguration('claudeNotifier.port')) {
                log('Port changed; restarting the listener.');
                stopListening();
                await startListening(readConfig());
            }
            if (event.affectsConfiguration('claudeNotifier.showStatusBarItem')) {
                if (readConfig().showStatusBarItem) {
                    statusItem?.show();
                } else {
                    statusItem?.hide();
                }
            }
            if (event.affectsConfiguration('claudeNotifier.manageHook') && readConfig().manageHook) {
                if (hookStatus() === 'stale') {
                    await install(false);
                }
            }
            if (event.affectsConfiguration('claudeNotifier.autoAccept.expireMinutes')) {
                scheduleAutoAcceptExpiry(readConfig());
            }
        }),

        // The registry routes by workspace folder, so adding or removing one has to be republished.
        vscode.workspace.onDidChangeWorkspaceFolders(() => publish())
    );

    context.subscriptions.push({ dispose: stopListening });
}

export function deactivate(): void {
    // Disarm first, so the blocking PreToolUse entry does not outlive the window that asked for it.
    // A window that is killed outright never gets here — which is what the disarmed-at-activation
    // check and the heartbeat repair cover instead.
    const wasArmed = autoAcceptArmed;
    autoAcceptArmed = false;
    if (autoAcceptExpiry) {
        clearTimeout(autoAcceptExpiry);
        autoAcceptExpiry = undefined;
    }

    stopListening();

    if (wasArmed) {
        try {
            if (readConfig().manageHook) {
                // `hookOptions` now sees no entry of its own, so the hook survives only if a peer
                // window is still armed.
                hookConfig.installHook(scriptPath, hookOptions());
            }
        } catch {
            // There is nothing to report to at shutdown, and both self-healing paths cover it.
        }
    }

    if (heartbeat) {
        clearInterval(heartbeat);
    }
}
