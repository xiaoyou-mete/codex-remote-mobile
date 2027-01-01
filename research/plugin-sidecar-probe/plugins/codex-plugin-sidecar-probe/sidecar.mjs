import { appendFileSync } from "node:fs";

const logPath = process.env.CODEX_SIDECAR_PROBE_LOG || "/private/tmp/codex-plugin-sidecar-events.ndjson";
function record(event, extra = {}) {
  try {
    appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...extra })}\n`);
  } catch {}
}

record("sidecar_started");
process.once("SIGTERM", () => {
  record("sidecar_sigterm");
  process.exit(0);
});
process.once("SIGINT", () => {
  record("sidecar_sigint");
  process.exit(0);
});
process.once("exit", (code) => record("sidecar_exit", { code }));
setInterval(() => {}, 60_000);
