import * as fs from 'fs';
import * as path from 'path';

/**
 * One VS Code window that is ready to show a notification. Published as a file so the hook script
 * — a separate short-lived process — can find the window that owns the project Claude is running in.
 */
export interface ListenerEntry {
    /** Stable per-window id; also the registry file name. */
    id: string;
    /** Loopback port this window's listener is bound to. */
    port: number;
    /** Shared secret this window expects in the X-Claude-Notifier-Token header. */
    token: string;
    /** Absolute workspace folder paths open in this window, used to match the session's cwd. */
    folders: string[];
    /**
     * Whether this window currently has auto-accept armed. Published because the hook entries live in
     * one shared settings file while the toggle is per-window: a window must not prune the blocking
     * `PreToolUse` entry that a *different* window is still relying on. Optional, so entries written
     * by an older version of the extension stay valid.
     */
    autoAccept?: boolean;
    /** Heartbeat, epoch ms. Entries older than STALE_MS are only tried as a last resort. */
    updatedAt: number;
}

/**
 * How long an entry stays authoritative. Windows refresh well inside this, so anything older is
 * likely a window that was killed without running deactivate.
 */
export const STALE_MS = 90_000;

/** Refresh interval; comfortably inside STALE_MS so a busy event loop cannot expire a live window. */
export const HEARTBEAT_MS = 30_000;

/**
 * One file per window rather than a shared array. Windows never write the same path, so there is no
 * read-modify-write race to lose an entry — the reason this is a directory and not a single JSON file.
 */
export function registryDir(storageDir: string): string {
    return path.join(storageDir, 'listeners');
}

function normalize(target: string): string {
    const resolved = path.resolve(target);
    // Windows and macOS paths are case-insensitive in practice; Linux is not.
    return process.platform === 'linux' ? resolved : resolved.toLowerCase();
}

/**
 * True when `child` is `parent` or sits underneath it. Compares on a separator boundary, so
 * `C:\work\app` does not swallow a session running in the unrelated `C:\work\app-legacy`.
 */
export function pathContains(parent: string, child: string): boolean {
    const a = normalize(parent);
    const b = normalize(child);
    if (a === b) {
        return true;
    }
    const prefix = a.endsWith(path.sep) ? a : a + path.sep;
    return b.startsWith(prefix);
}

/** Length of the most specific folder containing `cwd`, or 0 when none does. */
function folderScore(folders: string[], cwd: string): number {
    let best = 0;
    for (const folder of folders) {
        if (pathContains(folder, cwd)) {
            best = Math.max(best, normalize(folder).length);
        }
    }
    return best;
}

function isEntry(value: unknown): value is ListenerEntry {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return (
        typeof record.id === 'string' &&
        typeof record.port === 'number' &&
        record.port > 0 &&
        typeof record.token === 'string' &&
        Array.isArray(record.folders) &&
        record.folders.every(folder => typeof folder === 'string') &&
        (record.autoAccept === undefined || typeof record.autoAccept === 'boolean') &&
        typeof record.updatedAt === 'number'
    );
}

/**
 * True when any *other* live window has auto-accept armed. Used to decide whether the shared
 * `PreToolUse` entry has to stay in Claude Code's settings even though this window is disarmed.
 * Stale entries do not count: a window killed while armed must not keep the hook installed forever.
 */
export function othersArmed(entries: ListenerEntry[], selfId: string, now: number): boolean {
    return entries.some(
        entry => entry.id !== selfId && entry.autoAccept === true && now - entry.updatedAt <= STALE_MS
    );
}

/** Reads every published listener, skipping anything unreadable or malformed. */
export function readListeners(storageDir: string): ListenerEntry[] {
    const dir = registryDir(storageDir);
    let names: string[];
    try {
        names = fs.readdirSync(dir);
    } catch {
        return [];
    }

    const entries: ListenerEntry[] = [];
    for (const name of names) {
        if (!name.endsWith('.json')) {
            continue;
        }
        try {
            const parsed: unknown = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            if (isEntry(parsed)) {
                entries.push(parsed);
            }
        } catch {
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
export function rankListeners(
    entries: ListenerEntry[],
    cwd: string | undefined,
    now: number
): ListenerEntry[] {
    return [...entries].sort((a, b) => {
        const staleA = now - a.updatedAt > STALE_MS ? 1 : 0;
        const staleB = now - b.updatedAt > STALE_MS ? 1 : 0;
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

function entryPath(storageDir: string, id: string): string {
    return path.join(registryDir(storageDir), `${id}.json`);
}

/** Publishes or refreshes this window's entry. Writes via a temp file so no reader sees half a file. */
export function publishListener(storageDir: string, entry: ListenerEntry): void {
    const dir = registryDir(storageDir);
    fs.mkdirSync(dir, { recursive: true });
    const target = entryPath(storageDir, entry.id);
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(entry, null, 2), 'utf8');
    fs.renameSync(temp, target);
}

export function unpublishListener(storageDir: string, id: string): void {
    try {
        fs.unlinkSync(entryPath(storageDir, id));
    } catch {
        // Already gone.
    }
}

/**
 * Deletes entries left behind by windows that were killed. Bounded to entries well past STALE_MS so
 * a window that is merely busy — or a machine resuming from sleep — is never unpublished by a peer.
 */
export function pruneStaleListeners(storageDir: string, selfId: string, now: number): void {
    for (const entry of readListeners(storageDir)) {
        if (entry.id !== selfId && now - entry.updatedAt > STALE_MS * 4) {
            unpublishListener(storageDir, entry.id);
        }
    }
}
