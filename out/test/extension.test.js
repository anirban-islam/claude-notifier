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
const assert = __importStar(require("assert"));
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const listeners_1 = require("../listeners");
const server_1 = require("../server");
const hookConfig = __importStar(require("../hookConfig"));
const NOW = 1_760_000_000_000;
function entry(overrides) {
    return {
        id: 'id',
        port: 40000,
        token: 'token',
        folders: [],
        updatedAt: NOW,
        ...overrides
    };
}
suite('listeners: path matching', () => {
    const root = process.platform === 'win32' ? 'C:\\work' : '/work';
    const join = (...parts) => path.join(root, ...parts);
    test('a folder contains itself', () => {
        assert.strictEqual((0, listeners_1.pathContains)(join('app'), join('app')), true);
    });
    test('a folder contains its descendants', () => {
        assert.strictEqual((0, listeners_1.pathContains)(join('app'), join('app', 'src', 'deep')), true);
    });
    test('a sibling sharing a name prefix is not contained', () => {
        // The bug a naive startsWith would introduce: C:\work\app must not claim C:\work\app-legacy.
        assert.strictEqual((0, listeners_1.pathContains)(join('app'), join('app-legacy')), false);
    });
    test('a trailing separator on the parent does not change the answer', () => {
        assert.strictEqual((0, listeners_1.pathContains)(join('app') + path.sep, join('app', 'src')), true);
    });
    test('a parent is not contained by its own child', () => {
        assert.strictEqual((0, listeners_1.pathContains)(join('app', 'src'), join('app')), false);
    });
    if (process.platform !== 'linux') {
        test('matching ignores case where the filesystem does', () => {
            assert.strictEqual((0, listeners_1.pathContains)(join('App'), join('app', 'src')), true);
        });
    }
});
suite('listeners: routing', () => {
    const root = process.platform === 'win32' ? 'C:\\work' : '/work';
    const alpha = path.join(root, 'alpha');
    const beta = path.join(root, 'beta');
    test('the window holding the session folder wins, whatever its port', () => {
        const owner = entry({ id: 'owner', port: 55000, folders: [beta] });
        const other = entry({ id: 'other', port: 40000, folders: [alpha] });
        const ranked = (0, listeners_1.rankListeners)([other, owner], path.join(beta, 'src'), NOW);
        assert.strictEqual(ranked[0].id, 'owner');
    });
    test('the most specific matching folder wins in a multi-root setup', () => {
        const broad = entry({ id: 'broad', port: 40000, folders: [root] });
        const exact = entry({ id: 'exact', port: 50000, folders: [beta] });
        const ranked = (0, listeners_1.rankListeners)([broad, exact], path.join(beta, 'src'), NOW);
        assert.strictEqual(ranked[0].id, 'exact');
    });
    test('an unmatched folder still routes, to the lowest port, so it notifies exactly once', () => {
        const high = entry({ id: 'high', port: 55000, folders: [alpha] });
        const low = entry({ id: 'low', port: 40000, folders: [beta] });
        const ranked = (0, listeners_1.rankListeners)([high, low], path.join(root, 'gamma'), NOW);
        assert.strictEqual(ranked[0].id, 'low');
    });
    test('a payload with no cwd still routes to the lowest port', () => {
        const high = entry({ id: 'high', port: 55000 });
        const low = entry({ id: 'low', port: 40000 });
        assert.strictEqual((0, listeners_1.rankListeners)([high, low], undefined, NOW)[0].id, 'low');
    });
    test('stale entries sort last but are kept as a fallback', () => {
        const stale = entry({ id: 'stale', port: 40000, folders: [beta], updatedAt: NOW - listeners_1.STALE_MS - 1 });
        const fresh = entry({ id: 'fresh', port: 55000, folders: [] });
        const ranked = (0, listeners_1.rankListeners)([stale, fresh], path.join(beta, 'src'), NOW);
        assert.deepStrictEqual(ranked.map(item => item.id), ['fresh', 'stale']);
    });
});
suite('server: request parsing', () => {
    test('a category in the path is used', () => {
        assert.strictEqual((0, server_1.parseCategory)('/notify/finished'), 'finished');
    });
    test('a bare /notify is accepted and defers to the payload', () => {
        assert.strictEqual((0, server_1.parseCategory)('/notify'), '');
    });
    test('an unrelated path is not our route', () => {
        assert.strictEqual((0, server_1.parseCategory)('/'), undefined);
        assert.strictEqual((0, server_1.parseCategory)('/notify/finished/extra'), undefined);
    });
    test('the payload event names the category when the path does not', () => {
        assert.strictEqual((0, server_1.parseHookPayload)('{"hook_event_name":"Stop"}', '').category, 'finished');
        assert.strictEqual((0, server_1.parseHookPayload)('{"hook_event_name":"StopFailure"}', '').category, 'failure');
    });
    test('the path wins over the event', () => {
        assert.strictEqual((0, server_1.parseHookPayload)('{"hook_event_name":"Stop"}', 'permission').category, 'permission');
    });
    test('fields are lifted out of a real payload', () => {
        const request = (0, server_1.parseHookPayload)(JSON.stringify({
            hook_event_name: 'Stop',
            cwd: '/work/app',
            session_id: 'abc',
            last_assistant_message: 'All tests pass.',
            tool_name: 'Bash'
        }), 'finished');
        assert.strictEqual(request.cwd, '/work/app');
        assert.strictEqual(request.sessionId, 'abc');
        assert.strictEqual(request.lastAssistantMessage, 'All tests pass.');
        assert.strictEqual(request.toolName, 'Bash');
    });
    test('malformed and empty bodies still yield a usable request', () => {
        // A notification with no detail beats no notification, so parsing must never throw.
        for (const body of ['', '   ', 'not json', '[]', 'null', '{"cwd":42}']) {
            const request = (0, server_1.parseHookPayload)(body, 'permission');
            assert.strictEqual(request.category, 'permission');
            assert.strictEqual(request.cwd, undefined);
        }
    });
});
suite('hookConfig: editing Claude Code settings', () => {
    let tempDir;
    let previousConfigDir;
    const scriptPath = path.join('C:', 'storage', hookConfig.HOOK_SCRIPT_NAME);
    setup(() => {
        previousConfigDir = process.env.CLAUDE_CONFIG_DIR;
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-notifier-test-'));
        process.env.CLAUDE_CONFIG_DIR = tempDir;
    });
    teardown(() => {
        if (previousConfigDir === undefined) {
            delete process.env.CLAUDE_CONFIG_DIR;
        }
        else {
            process.env.CLAUDE_CONFIG_DIR = previousConfigDir;
        }
        fs.rmSync(tempDir, { recursive: true, force: true });
    });
    function write(settings) {
        fs.writeFileSync(hookConfig.settingsPath(), JSON.stringify(settings, null, 2), 'utf8');
    }
    function read() {
        return JSON.parse(fs.readFileSync(hookConfig.settingsPath(), 'utf8'));
    }
    test('installs into a machine with no settings file at all', () => {
        const result = hookConfig.installHook(scriptPath);
        assert.strictEqual(result.ok, true);
        assert.strictEqual(hookConfig.status(read(), scriptPath), 'current');
    });
    test('unrelated settings and other tools\u2019 hooks survive', () => {
        write({
            model: 'opus',
            theme: 'dark',
            hooks: {
                Stop: [{ hooks: [{ type: 'command', command: 'node other-notifier.js', async: true }] }],
                PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.sh' }] }]
            }
        });
        assert.strictEqual(hookConfig.installHook(scriptPath).ok, true);
        const after = read();
        assert.strictEqual(after.model, 'opus');
        assert.strictEqual(after.theme, 'dark');
        assert.strictEqual(after.hooks.PreToolUse[0].matcher, 'Bash');
        assert.strictEqual(after.hooks.PreToolUse[0].hooks[0].command, 'guard.sh');
        // The foreign Stop hook stays, and ours is appended next to it.
        const stopCommands = after.hooks.Stop.flatMap((group) => group.hooks.map((h) => h.command));
        assert.ok(stopCommands.includes('node other-notifier.js'));
        assert.strictEqual(hookConfig.status(after, scriptPath), 'current');
    });
    test('the original file is backed up before the first change', () => {
        write({ model: 'opus' });
        hookConfig.installHook(scriptPath);
        const backup = `${hookConfig.settingsPath()}.claude-notifier-backup`;
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), { model: 'opus' });
    });
    test('installing twice does not duplicate entries', () => {
        hookConfig.installHook(scriptPath);
        const first = read();
        const second = hookConfig.installHook(scriptPath);
        assert.strictEqual(second.changed, false, 'an up-to-date hook should not be rewritten');
        assert.deepStrictEqual(read(), first);
    });
    test('an upgrade re-points stale entries instead of stacking them', () => {
        const oldPath = path.join('C:', 'old-storage', hookConfig.HOOK_SCRIPT_NAME);
        hookConfig.installHook(oldPath);
        assert.strictEqual(hookConfig.status(read(), scriptPath), 'stale');
        hookConfig.installHook(scriptPath);
        const after = read();
        assert.strictEqual(hookConfig.status(after, scriptPath), 'current');
        const commands = Object.values(after.hooks).flatMap((groups) => groups.flatMap((group) => group.hooks.map((h) => h.command)));
        assert.strictEqual(commands.filter((command) => command.includes('old-storage')).length, 0, 'entries pointing at the previous install must be gone');
        assert.strictEqual(commands.length, hookConfig.HOOK_SPECS.length);
    });
    test('removal takes out only our entries', () => {
        write({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node other-notifier.js' }] }] } });
        hookConfig.installHook(scriptPath);
        assert.strictEqual(hookConfig.removeHook().ok, true);
        const after = read();
        assert.strictEqual(hookConfig.status(after, scriptPath), 'missing');
        assert.deepStrictEqual(after.hooks.Stop, [
            { hooks: [{ type: 'command', command: 'node other-notifier.js' }] }
        ]);
        assert.ok(!('Notification' in after.hooks), 'groups created only for us should be gone');
    });
    test('a settings file that does not parse is reported, never overwritten', () => {
        const broken = '{ "model": "opus", }';
        fs.writeFileSync(hookConfig.settingsPath(), broken, 'utf8');
        const result = hookConfig.installHook(scriptPath);
        assert.strictEqual(result.ok, false);
        assert.strictEqual(result.changed, false);
        assert.strictEqual(fs.readFileSync(hookConfig.settingsPath(), 'utf8'), broken);
    });
    test('a competing notifier and blocked hooks are diagnosed', () => {
        write({
            disableAllHooks: true,
            hooks: {
                Stop: [{ hooks: [{ type: 'command', command: 'node notify-plus.js' }] }]
            }
        });
        const warnings = hookConfig.diagnose(read()).join('\n');
        assert.match(warnings, /disableAllHooks/);
        assert.match(warnings, /duplicate notifications/);
    });
    test('a hook pointing at a script that no longer exists is diagnosed', () => {
        // What uninstalling used to leave behind: entries that look installed, naming a script inside a
        // global-storage directory VS Code has deleted. `node` exits with "Cannot find module" and the
        // hook is async, so this warning is the only place the failure can surface.
        hookConfig.installHook(path.join(tempDir, 'deleted-storage', hookConfig.HOOK_SCRIPT_NAME));
        assert.match(hookConfig.diagnose(read()).join('\n'), /does not exist/);
    });
    test('a hook pointing at a script that is present is not diagnosed', () => {
        const live = path.join(tempDir, hookConfig.HOOK_SCRIPT_NAME);
        fs.writeFileSync(live, '// hook', 'utf8');
        hookConfig.installHook(live);
        assert.doesNotMatch(hookConfig.diagnose(read()).join('\n'), /does not exist/);
    });
    test('removal clears entries whose script is already gone', () => {
        // The uninstall script's job, and it must not depend on the path still resolving.
        hookConfig.installHook(path.join(tempDir, 'deleted-storage', hookConfig.HOOK_SCRIPT_NAME));
        assert.strictEqual(hookConfig.removeHook().changed, true);
        assert.strictEqual(hookConfig.status(read(), scriptPath), 'missing');
    });
    if (process.platform !== 'linux') {
        test('a drive-letter case difference is not a stale hook', () => {
            // VS Code reports global storage as `c:\Users\…`; a hand-edit or another VS Code build says
            // `C:\Users\…`. Same file — treating them as different rewrote settings on every activation.
            hookConfig.installHook(scriptPath);
            assert.strictEqual(hookConfig.status(read(), scriptPath.replace(/^c:/i, 'C:')), 'current');
            assert.strictEqual(hookConfig.status(read(), scriptPath.replace(/^c:/i, 'c:')), 'current');
        });
    }
});
//# sourceMappingURL=extension.test.js.map