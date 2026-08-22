import * as http from 'http';
import * as crypto from 'crypto';
import { Logger } from './notify';
import { Category } from './hookConfig';

/** A single "Claude wants you" event, normalized from the hook payload. */
export interface NotifyRequest {
    category: Category;
    /** Hook event name, e.g. Notification or Stop. */
    event?: string;
    /** Tool awaiting approval, e.g. Bash or Edit. */
    toolName?: string;
    /** Human-readable message supplied by Claude Code. */
    message?: string;
    /** Final text of the turn — present on Stop, and the most useful thing to show on "finished". */
    lastAssistantMessage?: string;
    /** Why the turn failed, e.g. rate_limit or overloaded. */
    reason?: string;
    /** Working directory of the session that fired, so one listener can label many projects. */
    cwd?: string;
    sessionId?: string;
}

export interface NotifyServerOptions {
    /** Preferred port, or 0 to let the OS pick. A busy preferred port falls back to 0. */
    port: number;
    /** Required in the X-Claude-Notifier-Token header. */
    token: () => string;
    onNotify: (request: NotifyRequest) => void;
    /** Answers an auto-approve query. Omitted means "never approve". */
    onDecide?: (request: DecideRequest) => Decision;
    log: Logger;
}

/** A pending tool call the auto-approve hook is asking about. */
export interface DecideRequest {
    /** Tool awaiting a decision, e.g. Bash or Edit. */
    toolName?: string;
    /** The tool's arguments, as Claude Code sent them — the command, file path, and so on. */
    toolInput: Record<string, unknown>;
    cwd?: string;
    sessionId?: string;
}

export interface Decision {
    allow: boolean;
    /** Why, for the log and for `permissionDecisionReason`. Always populated. */
    reason: string;
}

export interface NotifyServer {
    server: http.Server;
    /** The port actually bound, which is what gets published to the registry. */
    port: number;
}

const MAX_BODY_BYTES = 64 * 1024;
const TOKEN_HEADER = 'x-claude-notifier-token';
const CATEGORIES: readonly Category[] = ['permission', 'waiting', 'finished', 'failure'];

function tokensMatch(expected: string, received: string): boolean {
    const a = Buffer.from(expected);
    const b = Buffer.from(received);
    // timingSafeEqual throws on length mismatch, so screen for that first.
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * A webpage can POST to localhost, but it cannot set a custom header without a CORS preflight
 * we never answer — and any such request still carries these fetch-metadata headers. Refusing
 * them keeps drive-by browser traffic out even before the token is checked.
 */
function isBrowserOriginated(req: http.IncomingMessage): boolean {
    return Boolean(req.headers.origin || req.headers['sec-fetch-mode'] || req.headers.referer);
}

function readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;

        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new Error('request body too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function asString(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Falls back to the event name when the URL carried no usable category. */
function categoryFromEvent(event: string | undefined): Category {
    switch (event) {
        case 'Stop':
        case 'SubagentStop':
            return 'finished';
        case 'StopFailure':
            return 'failure';
        case 'Elicitation':
            return 'waiting';
        default:
            return 'permission';
    }
}

/**
 * `undefined` means "not our route". An empty string means the route was valid but named no usable
 * category, in which case the payload's event name decides.
 */
export function parseCategory(url: string | undefined): Category | '' | undefined {
    const match = /^\/notify(?:\/([A-Za-z]+))?\/?$/.exec(url ?? '');
    if (!match) {
        return undefined;
    }
    return CATEGORIES.find(candidate => candidate === match[1]) ?? '';
}

/** Pulls the fields we care about out of a Claude Code hook payload, tolerating a missing body. */
export function parseHookPayload(raw: string, category: Category | ''): NotifyRequest {
    let body: Record<string, unknown> = {};
    if (raw.trim()) {
        try {
            const parsed: unknown = JSON.parse(raw);
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                body = parsed as Record<string, unknown>;
            }
        } catch {
            // Leave the fields undefined; a notification with no detail still beats none.
        }
    }

    const event = asString(body.hook_event_name);
    return {
        category: category || categoryFromEvent(event),
        event,
        toolName: asString(body.tool_name),
        message: asString(body.message),
        lastAssistantMessage: asString(body.last_assistant_message),
        reason: asString(body.reason) ?? asString(body.error_type),
        cwd: asString(body.cwd),
        sessionId: asString(body.session_id)
    };
}

/** True when `url` is the auto-approve query route. */
export function isDecideRoute(url: string | undefined): boolean {
    return /^\/decide\/?$/.test(url ?? '');
}

/** Pulls the fields the approval policy needs out of a PreToolUse payload. */
export function parseDecidePayload(raw: string): DecideRequest {
    let body: Record<string, unknown> = {};
    if (raw.trim()) {
        try {
            const parsed: unknown = JSON.parse(raw);
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                body = parsed as Record<string, unknown>;
            }
        } catch {
            // An unreadable payload is one the policy cannot vet, so it simply will not match an
            // allowed tool and the request is refused.
        }
    }

    const input = body.tool_input;
    return {
        toolName: asString(body.tool_name),
        toolInput:
            typeof input === 'object' && input !== null && !Array.isArray(input)
                ? (input as Record<string, unknown>)
                : {},
        cwd: asString(body.cwd),
        sessionId: asString(body.session_id)
    };
}

function bind(server: http.Server, port: number): Promise<number> {
    return new Promise((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
            server.removeListener('listening', onListening);
            reject(err);
        };
        const onListening = () => {
            server.removeListener('error', onError);
            const address = server.address();
            resolve(typeof address === 'object' && address !== null ? address.port : port);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '127.0.0.1');
    });
}

/**
 * Listens on loopback for events forwarded by the hook script. Binds an ephemeral port by default,
 * so any number of VS Code windows can listen at once and none has to lose a race for a fixed port.
 */
export async function createNotifyServer(options: NotifyServerOptions): Promise<NotifyServer> {
    const server = http.createServer((req, res) => {
        const isPost = req.method === 'POST';
        const decide = isPost && isDecideRoute(req.url);
        const category = isPost && !decide ? parseCategory(req.url) : undefined;
        if (!decide && category === undefined) {
            res.writeHead(404).end();
            return;
        }

        if (isBrowserOriginated(req)) {
            options.log('Rejected a browser-originated request.');
            res.writeHead(403).end();
            return;
        }

        const received = req.headers[TOKEN_HEADER];
        if (typeof received !== 'string' || !tokensMatch(options.token(), received)) {
            options.log('Rejected a request with a missing or invalid token.');
            res.writeHead(401).end();
            return;
        }

        readBody(req)
            .then(raw => {
                if (decide) {
                    // Unlike /notify, this route has to answer: the hook process turns the body into
                    // the permission decision it prints on stdout.
                    const decision: Decision = options.onDecide
                        ? options.onDecide(parseDecidePayload(raw))
                        : { allow: false, reason: 'auto-accept is not configured in this window' };
                    const payload = Buffer.from(JSON.stringify(decision), 'utf8');
                    res.writeHead(200, {
                        'Content-Type': 'application/json',
                        'Content-Length': payload.length
                    }).end(payload);
                    return;
                }

                options.onNotify(parseHookPayload(raw, category ?? ''));
                // 204 with no body, deliberately. Claude Code validates a 2xx JSON body against the
                // hook output schema and reports a mismatch as a non-blocking error; an empty body
                // is the documented "success, no output" response.
                res.writeHead(204).end();
            })
            .catch(err => {
                options.log(`Failed to read request: ${err.message}`);
                res.writeHead(400).end();
            });
    });

    server.on('error', (err: NodeJS.ErrnoException) => {
        options.log(`Listener error: ${err.message}`);
    });

    let port: number;
    try {
        port = await bind(server, options.port);
    } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (options.port !== 0 && code === 'EADDRINUSE') {
            // A pinned port that is taken must not leave this window silent, so fall back to any port.
            options.log(`Port ${options.port} is in use; using an automatically chosen port instead.`);
            port = await bind(server, 0);
        } else {
            throw err;
        }
    }

    options.log(`Listening on http://127.0.0.1:${port}/notify`);
    return { server, port };
}
