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
exports.parseCategory = parseCategory;
exports.parseHookPayload = parseHookPayload;
exports.createNotifyServer = createNotifyServer;
const http = __importStar(require("http"));
const crypto = __importStar(require("crypto"));
const MAX_BODY_BYTES = 64 * 1024;
const TOKEN_HEADER = 'x-claude-notifier-token';
const CATEGORIES = ['permission', 'waiting', 'finished', 'failure'];
function tokensMatch(expected, received) {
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
function isBrowserOriginated(req) {
    return Boolean(req.headers.origin || req.headers['sec-fetch-mode'] || req.headers.referer);
}
function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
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
function asString(value) {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}
/** Falls back to the event name when the URL carried no usable category. */
function categoryFromEvent(event) {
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
function parseCategory(url) {
    const match = /^\/notify(?:\/([A-Za-z]+))?\/?$/.exec(url ?? '');
    if (!match) {
        return undefined;
    }
    return CATEGORIES.find(candidate => candidate === match[1]) ?? '';
}
/** Pulls the fields we care about out of a Claude Code hook payload, tolerating a missing body. */
function parseHookPayload(raw, category) {
    let body = {};
    if (raw.trim()) {
        try {
            const parsed = JSON.parse(raw);
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                body = parsed;
            }
        }
        catch {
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
function bind(server, port) {
    return new Promise((resolve, reject) => {
        const onError = (err) => {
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
async function createNotifyServer(options) {
    const server = http.createServer((req, res) => {
        const category = req.method === 'POST' ? parseCategory(req.url) : undefined;
        if (category === undefined) {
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
            options.onNotify(parseHookPayload(raw, category));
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
    server.on('error', (err) => {
        options.log(`Listener error: ${err.message}`);
    });
    let port;
    try {
        port = await bind(server, options.port);
    }
    catch (err) {
        const code = err.code;
        if (options.port !== 0 && code === 'EADDRINUSE') {
            // A pinned port that is taken must not leave this window silent, so fall back to any port.
            options.log(`Port ${options.port} is in use; using an automatically chosen port instead.`);
            port = await bind(server, 0);
        }
        else {
            throw err;
        }
    }
    options.log(`Listening on http://127.0.0.1:${port}/notify`);
    return { server, port };
}
//# sourceMappingURL=server.js.map