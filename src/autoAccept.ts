/**
 * The approval policy: given a pending tool call, decide whether to answer its permission prompt.
 *
 * Kept separate from the extension, and free of any `vscode` import, because this is the one part of
 * the extension whose mistakes are not recoverable. Reporting a prompt late is an annoyance; granting
 * a `rm -rf` that the user would have refused is not. So it is a plain function over plain data —
 * directly testable, with no window state, no timers and no I/O reachable from it.
 *
 * Everything here refuses by default. `allow` is returned only when the feature is armed, the tool is
 * listed, and no deny pattern matches.
 */

import type { DecideRequest, Decision } from './server';

export interface Policy {
    /** Whether the window has auto-accept turned on. */
    armed: boolean;
    /** Tool names that may be approved, or `*` for every tool. */
    tools: string[];
    /** Regular-expression sources that veto an approval. */
    deny: string[];
}

export interface DenyList {
    patterns: { source: string; regex: RegExp }[];
    /** Sources that are not valid regular expressions. */
    invalid: string[];
}

let cache: { key: string; list: DenyList } | undefined;

/**
 * Compiles the deny list, caching the result. The cache matters because this runs on every tool call
 * while armed, and because it keeps a broken pattern from being reported once per call.
 */
export function denyList(sources: string[]): DenyList {
    // Serialized rather than joined, so ["a b"] and ["a","b"] cannot produce the same key.
    const key = JSON.stringify(sources);
    if (cache?.key === key) {
        return cache.list;
    }

    const patterns: DenyList['patterns'] = [];
    const invalid: string[] = [];
    for (const source of sources) {
        if (!source.trim()) {
            continue;
        }
        try {
            // Case-insensitive: `DROP TABLE` and `drop table` are the same hazard.
            patterns.push({ source, regex: new RegExp(source, 'i') });
        } catch {
            invalid.push(source);
        }
    }

    const list: DenyList = { patterns, invalid };
    cache = { key, list };
    return list;
}

export function toolAllowed(tool: string, allowed: string[]): boolean {
    return allowed.some(entry => entry === '*' || entry === tool);
}

/**
 * Everything about a pending call that a deny pattern should be able to match on: the tool name, the
 * shell command if there is one, and the whole argument object, so file paths and flags are covered
 * for tools that are not Bash.
 *
 * `undefined` means the arguments could not be rendered, which the caller treats as a refusal — a
 * call that cannot be inspected is one whose safety cannot be established.
 */
export function toolText(request: DecideRequest): string | undefined {
    let serialized: string;
    try {
        serialized = JSON.stringify(request.toolInput) ?? '';
    } catch {
        return undefined;
    }
    const command = typeof request.toolInput.command === 'string' ? request.toolInput.command : '';
    // The command appears on its own line as well as inside the JSON, so a pattern written for a
    // shell — using \b, and not expecting JSON's backslash escaping — matches Bash calls as intended.
    return `${request.toolName ?? ''}\n${command}\n${serialized}`.slice(0, 20_000);
}

/** The one line worth logging about a call: its command, path or target. */
export function describeCall(request: DecideRequest): string {
    for (const key of ['command', 'file_path', 'path', 'url', 'pattern']) {
        const value = request.toolInput[key];
        if (typeof value === 'string' && value) {
            return value;
        }
    }
    return '';
}

export function decide(request: DecideRequest, policy: Policy): Decision {
    if (!policy.armed) {
        return { allow: false, reason: 'auto-accept is off in this window' };
    }

    const tool = request.toolName ?? '';
    if (!tool) {
        // A payload that does not name its tool is one this policy cannot reason about: it is what a
        // malformed, truncated or unrecognised `PreToolUse` body parses to, and `deny` has almost
        // nothing to match against. `*` would otherwise approve it sight unseen.
        return { allow: false, reason: 'the pending call did not name a tool' };
    }
    if (!toolAllowed(tool, policy.tools)) {
        return { allow: false, reason: `${tool} is not in claudeNotifier.autoAccept.tools` };
    }

    const list = denyList(policy.deny);
    if (list.invalid.length > 0) {
        // A pattern that does not compile is a guard its author believes is in force. Approving while
        // one is broken would quietly remove exactly the protection they asked for, so nothing is
        // approved until it is fixed.
        return {
            allow: false,
            reason: `a claudeNotifier.autoAccept.deny pattern is invalid: ${list.invalid.join(', ')}`
        };
    }

    const text = toolText(request);
    if (text === undefined) {
        return { allow: false, reason: 'the tool arguments could not be inspected' };
    }
    for (const pattern of list.patterns) {
        if (pattern.regex.test(text)) {
            return { allow: false, reason: `matched claudeNotifier.autoAccept.deny: ${pattern.source}` };
        }
    }

    return { allow: true, reason: 'Auto-accepted by Claude Notifier' };
}
