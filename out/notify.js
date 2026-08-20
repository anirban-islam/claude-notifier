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
exports.osNotify = osNotify;
const child_process_1 = require("child_process");
const os = __importStar(require("os"));
/**
 * Well-known shell-link AppUserModelID for Windows PowerShell. Windows refuses to display a
 * toast whose AppID has no Start Menu shortcut, and this one always does — borrowing it means
 * we never have to register our own.
 */
const POWERSHELL_APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';
/** Reads its text from the environment, so no user string is ever parsed as PowerShell. */
const WINDOWS_TOAST_SCRIPT = `
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$text = $xml.GetElementsByTagName('text')
[void]$text.Item(0).AppendChild($xml.CreateTextNode($env:CN_TITLE))
[void]$text.Item(1).AppendChild($xml.CreateTextNode($env:CN_BODY))
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:CN_APP_ID).Show($toast)
`;
/** `system attribute` pulls the env var, so AppleScript never sees the raw text either. */
const MACOS_TOAST_SCRIPT = 'display notification (system attribute "CN_BODY") with title (system attribute "CN_TITLE")';
/**
 * Shows a notification owned by the operating system, so it appears whether or not VS Code is
 * focused. Deliberately dependency-free: shelling out avoids a native module that would have to
 * match Electron's ABI and be shipped unpacked in the VSIX.
 */
function osNotify(payload, log) {
    const env = {
        ...process.env,
        CN_TITLE: payload.title,
        CN_BODY: payload.body,
        CN_APP_ID: POWERSHELL_APP_ID
    };
    let command;
    let args;
    switch (os.platform()) {
        case 'win32':
            command = 'powershell.exe';
            args = [
                '-NoProfile',
                '-NonInteractive',
                '-WindowStyle',
                'Hidden',
                // Base64/UTF-16LE sidesteps every layer of shell and PowerShell quoting.
                '-EncodedCommand',
                Buffer.from(WINDOWS_TOAST_SCRIPT, 'utf16le').toString('base64')
            ];
            break;
        case 'darwin':
            command = 'osascript';
            args = ['-e', MACOS_TOAST_SCRIPT];
            break;
        default:
            command = 'notify-send';
            args = [
                '--app-name',
                'Claude Code',
                '-u',
                payload.urgent ? 'critical' : 'normal',
                '--',
                payload.title,
                payload.body
            ];
            break;
    }
    try {
        const child = (0, child_process_1.spawn)(command, args, { env, windowsHide: true });
        let stderr = '';
        child.stderr?.on('data', chunk => {
            stderr += chunk.toString();
        });
        child.on('error', err => {
            log(`OS notification failed: could not run ${command} (${err.message})`);
        });
        child.on('exit', code => {
            if (code !== 0) {
                const detail = stderr.trim();
                log(`OS notification failed: ${command} exited ${code}${detail ? ` — ${detail}` : ''}`);
            }
        });
    }
    catch (err) {
        log(`OS notification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
}
//# sourceMappingURL=notify.js.map