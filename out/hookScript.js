"use strict";
/**
 * The process Claude Code actually launches. Registered in `~/.claude/settings.json` as a
 * `command` hook with `async: true`, which is the whole reason this file exists rather than the
 * simpler `http` hook type: an http hook that cannot connect produces a non-blocking error, and
 * Claude Code prints those to the transcript as a `hook error` notice. With the extension's listener
 * down — VS Code closed, or simply not started yet — that notice would appear on every permission
 * prompt and every turn. `async` command hooks have no such user-facing error surface, so this script
 * takes on the job of failing invisibly.
 *
 * It is copied to `<globalStorage>/claude-notifier-hook.js` at activation, which is also where the
 * listener registry lives — so `__dirname` is the registry root and needs no configuration.
 */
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
const http = __importStar(require("http"));
const path = __importStar(require("path"));
const listeners_1 = require("./listeners");
/** Total time the script may spend before giving up, well inside the hook's own timeout. */
const STDIN_TIMEOUT_MS = 3000;
const REQUEST_TIMEOUT_MS = 1500;
/**
 * Nothing this script can hit is worth reporting: a missing registry, a closed window and a refused
 * port are all the normal "no VS Code listening" case. Exiting 0 unconditionally is what keeps the
 * hook silent.
 */
function quit() {
    process.exit(0);
}
process.on('uncaughtException', quit);
process.on('unhandledRejection', quit);
function readStdin() {
    return new Promise(resolve => {
        let data = '';
        let settled = false;
        const finish = () => {
            if (!settled) {
                settled = true;
                resolve(data);
            }
        };
        // Claude Code always pipes the payload, but a manual run from a shell would otherwise hang
        // holding the terminal open.
        const timer = setTimeout(finish, STDIN_TIMEOUT_MS);
        timer.unref?.();
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', chunk => {
            data += chunk;
        });
        process.stdin.on('end', finish);
        process.stdin.on('error', finish);
    });
}
/** Only `cwd` matters for routing; everything else is passed through untouched. */
function extractCwd(raw) {
    try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === 'object' && parsed !== null) {
            const cwd = parsed.cwd;
            if (typeof cwd === 'string' && cwd.length > 0) {
                return path.resolve(cwd);
            }
        }
    }
    catch {
        // Not JSON, or an empty body — route by fallback instead.
    }
    return undefined;
}
/** Resolves true when the window accepted the event, so the caller knows not to try another. */
function deliver(entry, category, body) {
    return new Promise(resolve => {
        const payload = Buffer.from(body, 'utf8');
        const request = http.request({
            host: '127.0.0.1',
            port: entry.port,
            path: `/notify/${encodeURIComponent(category)}`,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': payload.length,
                'X-Claude-Notifier-Token': entry.token
            },
            timeout: REQUEST_TIMEOUT_MS
        }, response => {
            const status = response.statusCode ?? 0;
            response.resume();
            // A live window that rejected the event has not notified anyone, so let the caller
            // fall through to the next candidate.
            resolve(status >= 200 && status < 300);
        });
        request.on('error', () => resolve(false));
        request.on('timeout', () => {
            request.destroy();
            resolve(false);
        });
        request.end(payload);
    });
}
async function main() {
    const category = process.argv[2] || 'permission';
    const body = await readStdin();
    const cwd = extractCwd(body);
    // Ranked so the window owning this project is tried first, and exactly one window is notified.
    const candidates = (0, listeners_1.rankListeners)((0, listeners_1.readListeners)(__dirname), cwd, Date.now());
    for (const entry of candidates) {
        if (await deliver(entry, category, body)) {
            break;
        }
    }
    quit();
}
void main();
//# sourceMappingURL=hookScript.js.map