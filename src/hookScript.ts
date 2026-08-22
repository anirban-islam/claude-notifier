/**
 * The process Claude Code actually launches. It has two jobs, chosen by `argv[2]`.
 *
 * For the notification categories it is registered as a `command` hook with `async: true`, which is
 * the whole reason this file exists rather than the simpler `http` hook type: an http hook that
 * cannot connect produces a non-blocking error, and Claude Code prints those to the transcript as a
 * `hook error` notice. With the extension's listener down — VS Code closed, or simply not started
 * yet — that notice would appear on every permission prompt and every turn. `async` command hooks
 * have no such user-facing error surface, so this script takes on the job of failing invisibly.
 *
 * For `autoApprove` it is a synchronous `PreToolUse` hook and has to answer rather than notify: it
 * asks the window that owns the project whether auto-accept is armed, and prints Claude Code's
 * permission-decision JSON on stdout if so. Printing nothing is "no decision", which lands the user
 * back at the ordinary prompt — so every failure here, from a closed window to a timeout, degrades
 * to being asked normally. It must also never exit non-zero: exit 2 would *block* the tool call.
 *
 * It is copied to `<globalStorage>/claude-notifier-hook.js` at activation, which is also where the
 * listener registry lives — so `__dirname` is the registry root and needs no configuration.
 */

import * as http from 'http';
import * as path from 'path';
import { rankListeners, readListeners, ListenerEntry } from './listeners';
import { AUTO_APPROVE_ARG } from './hookConfig';
import type { Decision } from './server';

/** Total time the script may spend before giving up, well inside the hook's own timeout. */
const STDIN_TIMEOUT_MS = 3000;
const REQUEST_TIMEOUT_MS = 1500;

/**
 * The auto-approve path blocks a tool call, so its budget is much tighter than the notification
 * path's. Overrunning it is harmless — Claude Code just asks the user — but it is dead time on every
 * call, so it is kept short enough not to be felt.
 */
const DECIDE_BUDGET_MS = 2500;
const DECIDE_REQUEST_TIMEOUT_MS = 1200;
const DECIDE_STDIN_TIMEOUT_MS = 1000;
/** Claude Code caps hook output strings at 10,000 characters; a reason needs far less. */
const REASON_LIMIT = 300;

/**
 * Nothing this script can hit is worth reporting: a missing registry, a closed window and a refused
 * port are all the normal "no VS Code listening" case. Exiting 0 unconditionally is what keeps the
 * hook silent.
 */
function quit(): never {
    process.exit(0);
}

process.on('uncaughtException', quit);
process.on('unhandledRejection', quit);

function readStdin(timeoutMs: number): Promise<string> {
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
        const timer = setTimeout(finish, timeoutMs);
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
function extractCwd(raw: string): string | undefined {
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === 'object' && parsed !== null) {
            const cwd = (parsed as Record<string, unknown>).cwd;
            if (typeof cwd === 'string' && cwd.length > 0) {
                return path.resolve(cwd);
            }
        }
    } catch {
        // Not JSON, or an empty body — route by fallback instead.
    }
    return undefined;
}

/** Resolves true when the window accepted the event, so the caller knows not to try another. */
function deliver(entry: ListenerEntry, category: string, body: string): Promise<boolean> {
    return new Promise(resolve => {
        const payload = Buffer.from(body, 'utf8');
        const request = http.request(
            {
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
            },
            response => {
                const status = response.statusCode ?? 0;
                response.resume();
                // A live window that rejected the event has not notified anyone, so let the caller
                // fall through to the next candidate.
                resolve(status >= 200 && status < 300);
            }
        );

        request.on('error', () => resolve(false));
        request.on('timeout', () => {
            request.destroy();
            resolve(false);
        });
        request.end(payload);
    });
}

/**
 * Asks one window for a decision. `undefined` means that window did not answer at all — a closed
 * VS Code, a stale registry entry, a port now owned by something else — so the caller should try the
 * next candidate. A returned decision is final, including a refusal.
 */
function requestDecision(
    entry: ListenerEntry,
    body: string,
    deadline: number
): Promise<Decision | undefined> {
    return new Promise(resolve => {
        const budget = Math.min(DECIDE_REQUEST_TIMEOUT_MS, deadline - Date.now());
        if (budget <= 0) {
            resolve(undefined);
            return;
        }

        const payload = Buffer.from(body, 'utf8');
        const request = http.request(
            {
                host: '127.0.0.1',
                port: entry.port,
                path: '/decide',
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': payload.length,
                    'X-Claude-Notifier-Token': entry.token
                },
                timeout: budget
            },
            response => {
                if ((response.statusCode ?? 0) !== 200) {
                    response.resume();
                    resolve(undefined);
                    return;
                }

                let raw = '';
                response.setEncoding('utf8');
                response.on('data', chunk => {
                    // A decision is a few dozen bytes; anything bigger is not one.
                    if (raw.length < 64 * 1024) {
                        raw += chunk;
                    }
                });
                response.on('error', () => resolve(undefined));
                response.on('end', () => {
                    try {
                        const parsed: unknown = JSON.parse(raw);
                        if (typeof parsed === 'object' && parsed !== null) {
                            const record = parsed as Record<string, unknown>;
                            // Anything other than an explicit `true` is a refusal.
                            resolve({
                                allow: record.allow === true,
                                reason: typeof record.reason === 'string' ? record.reason : ''
                            });
                            return;
                        }
                    } catch {
                        // Not a decision.
                    }
                    resolve(undefined);
                });
            }
        );

        request.on('error', () => resolve(undefined));
        request.on('timeout', () => {
            request.destroy();
            resolve(undefined);
        });
        request.end(payload);
    });
}

/**
 * Waits for the pipe to accept the text before returning. `process.exit` discards whatever is still
 * buffered, and stdout is a pipe here — so writing and exiting immediately can drop the decision and
 * silently turn an approval back into a prompt.
 */
function emit(text: string): Promise<void> {
    return new Promise(resolve => {
        process.stdout.write(text, () => resolve());
    });
}

/**
 * Prints an `allow` decision if the window owning this project says auto-accept is armed. Writes
 * nothing in every other case, which is Claude Code's "no decision" and leaves the normal prompt.
 */
async function autoApprove(body: string): Promise<void> {
    const deadline = Date.now() + DECIDE_BUDGET_MS;
    // Ranked so the window owning this project decides, not merely the first one running.
    const candidates = rankListeners(readListeners(__dirname), extractCwd(body), Date.now());

    for (const entry of candidates) {
        if (Date.now() >= deadline) {
            return;
        }
        const decision = await requestDecision(entry, body, deadline);
        if (!decision) {
            continue;
        }
        if (decision.allow) {
            await emit(
                JSON.stringify({
                    hookSpecificOutput: {
                        hookEventName: 'PreToolUse',
                        permissionDecision: 'allow',
                        permissionDecisionReason:
                            decision.reason.slice(0, REASON_LIMIT) || 'Auto-accepted by Claude Notifier'
                    }
                })
            );
        }
        return;
    }
}

async function main(): Promise<void> {
    const arg = process.argv[2] || 'permission';

    if (arg === AUTO_APPROVE_ARG) {
        await autoApprove(await readStdin(DECIDE_STDIN_TIMEOUT_MS));
        quit();
    }

    const body = await readStdin(STDIN_TIMEOUT_MS);
    const cwd = extractCwd(body);

    // Ranked so the window owning this project is tried first, and exactly one window is notified.
    const candidates = rankListeners(readListeners(__dirname), cwd, Date.now());
    for (const entry of candidates) {
        if (await deliver(entry, arg, body)) {
            break;
        }
    }
    quit();
}

void main();
