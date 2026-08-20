// Removed in 1.0.0. The managed terminal scraped the Claude Code TUI through node-pty, a native
// module that has to match each VS Code build's Electron ABI — it would have failed to load for most
// Marketplace users. Notifications now come from Claude Code's own hooks (src/hookConfig.ts).
//
// This file is an empty module only so a build cannot break on a stale node-pty import; delete it.
export {};
