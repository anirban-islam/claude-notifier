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
exports.HEARTBEAT_MS = exports.STALE_MS = void 0;
exports.registryDir = registryDir;
exports.pathContains = pathContains;
exports.readListeners = readListeners;
exports.rankListeners = rankListeners;
exports.publishListener = publishListener;
exports.unpublishListener = unpublishListener;
exports.pruneStaleListeners = pruneStaleListeners;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
/**
 * How long an entry stays authoritative. Windows refresh well inside this, so anything older is
 * likely a window that was killed without running deactivate.
 */
exports.STALE_MS = 90_000;
/** Refresh interval; comfortably inside STALE_MS so a busy event loop cannot expire a live window. */
exports.HEARTBEAT_MS = 30_000;
/**
 * One file per window rather than a shared array. Windows never write the same path, so there is no
 * read-modify-write race to lose an entry — the reason this is a directory and not a single JSON file.
 */
function registryDir(storageDir) {
    return path.join(storageDir, 'listeners');
}
function normalize(target) {
    const resolved = path.resolve(target);
    // Windows and macOS paths are case-insensitive in practice; Linux is not.
    return process.platform === 'linux' ? resolved : resolved.toLowerCase();
}
/**
 * True when `child` is `parent` or sits underneath it. Compares on a separator boundary, so
 * `C:\work\app` does not swallow a session running in the unrelated `C:\work\app-legacy`.
 */
function pathContains(parent, child) {
    const a = normalize(parent);
    const b = normalize(child);
    if (a === b) {
        return true;
    }
    const prefix = a.endsWith(path.sep) ? a : a + path.sep;
    return b.startsWith(prefix);
}
/** Length of the most specific folder containing `cwd`, or 0 when none does. */
function folderScore(folders, cwd) {
    let best = 0;
    for (const folder of folders) {
        if (pathContains(folder, cwd)) {
            best = Math.max(best, normalize(folder).length);
        }
    }
    return best;
}
function isEntry(value) {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value;
    return (typeof record.id === 'string' &&
        typeof record.port === 'number' &&
        record.port > 0 &&
        typeof record.token === 'string' &&
        Array.isArray(record.folders) &&
        record.folders.every(folder => typeof folder === 'string') &&
        typeof record.updatedAt === 'number');
}
/** Reads every published listener, skipping anything unreadable or malformed. */
function readListeners(storageDir) {
    const dir = registryDir(storageDir);
    let names;
    try {
        names = fs.readdirSync(dir);
    }
    catch {
        return [];
    }
    const entries = [];
    for (const name of names) {
        if (!name.endsWith('.json')) {
            continue;
        }
        try {
            const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            if (isEntry(parsed)) {
                entries.push(parsed);
            }
        }
        catch {
            // A half-written or hand-mangled file is simply not a listener.
        }
    }
    return entries;
}
/**
 * Orders listeners by how well they own `cwd`: the window with the most specific matching workspace
 * folder first, then — so an unmatched folder still notifies exactly once rather than not at all —
 * the lowest port. Stale entries sort last instead of being dropped, since trying a dead port costs
 * one refused connection while dropping a live-but-sleepy window costs the notification.
 */
function rankListeners(entries, cwd, now) {
    return [...entries].sort((a, b) => {
        const staleA = now - a.updatedAt > exports.STALE_MS ? 1 : 0;
        const staleB = now - b.updatedAt > exports.STALE_MS ? 1 : 0;
        if (staleA !== staleB) {
            return staleA - staleB;
        }
        if (cwd) {
            const scoreA = folderScore(a.folders, cwd);
            const scoreB = folderScore(b.folders, cwd);
            if (scoreA !== scoreB) {
                return scoreB - scoreA;
            }
        }
        return a.port - b.port;
    });
}
function entryPath(storageDir, id) {
    return path.join(registryDir(storageDir), `${id}.json`);
}
/** Publishes or refreshes this window's entry. Writes via a temp file so no reader sees half a file. */
function publishListener(storageDir, entry) {
    const dir = registryDir(storageDir);
    fs.mkdirSync(dir, { recursive: true });
    const target = entryPath(storageDir, entry.id);
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(entry, null, 2), 'utf8');
    fs.renameSync(temp, target);
}
function unpublishListener(storageDir, id) {
    try {
        fs.unlinkSync(entryPath(storageDir, id));
    }
    catch {
        // Already gone.
    }
}
/**
 * Deletes entries left behind by windows that were killed. Bounded to entries well past STALE_MS so
 * a window that is merely busy — or a machine resuming from sleep — is never unpublished by a peer.
 */
function pruneStaleListeners(storageDir, selfId, now) {
    for (const entry of readListeners(storageDir)) {
        if (entry.id !== selfId && now - entry.updatedAt > exports.STALE_MS * 4) {
            unpublishListener(storageDir, entry.id);
        }
    }
}
//# sourceMappingURL=listeners.js.map