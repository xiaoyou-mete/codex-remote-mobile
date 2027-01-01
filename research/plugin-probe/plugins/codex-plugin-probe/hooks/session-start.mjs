import { appendFileSync } from "node:fs";

const logPath = process.env.CODEX_PLUGIN_PROBE_HOOK_LOG || "/private/tmp/codex-plugin-probe-hooks.ndjson";
try {
  appendFileSync(logPath, `${JSON.stringify({
    at: new Date().toISOString(),
    pid: process.pid,
    event: "SessionStart",
    pluginRoot: process.env.PLUGIN_ROOT || null,
    pluginData: process.env.PLUGIN_DATA || null,
  })}\n`);
} catch {
  // The hook is a harmless probe and has no required output.
}
