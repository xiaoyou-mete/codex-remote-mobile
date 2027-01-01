import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const logPath = process.env.CODEX_SIDECAR_PROBE_LOG || "/private/tmp/codex-plugin-sidecar-events.ndjson";
const sidecarPath = join(dirname(fileURLToPath(import.meta.url)), "sidecar.mjs");
let stopping = false;
let child = null;
let restartTimer = null;

function record(event, extra = {}) {
  try {
    appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...extra })}\n`);
  } catch {}
}

function startSidecar() {
  if (stopping || child) return;
  child = spawn(process.execPath, [sidecarPath], {
    cwd: dirname(sidecarPath),
    env: { ...process.env, CODEX_SIDECAR_PROBE_LOG: logPath },
    stdio: "ignore",
  });
  record("sidecar_spawned", { childPid: child.pid });
  child.once("exit", (code, signal) => {
    const oldPid = child?.pid;
    child = null;
    record("sidecar_exit_seen", { childPid: oldPid, code, signal });
    if (!stopping) {
      restartTimer = setTimeout(() => {
        restartTimer = null;
        startSidecar();
      }, 100);
      restartTimer.unref?.();
    }
  });
}

async function stopSidecar() {
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  const current = child;
  child = null;
  if (!current) return;
  record("sidecar_stop_requested", { childPid: current.pid });
  current.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 1000);
    current.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  record("sidecar_stopped", { childPid: current.pid });
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handleMessage(message) {
  record("mcp_message", { method: message.method || null, id: message.id ?? null });
  if (message.method === "server/discover") return send({ jsonrpc: "2.0", id: message.id, result: {} });
  if (message.method === "initialize") {
    return send({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: message.params?.protocolVersion || "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "codex-plugin-sidecar-probe", version: "0.0.1" },
    } });
  }
  if (message.method === "tools/list") return send({ jsonrpc: "2.0", id: message.id, result: { tools: [] } });
  if (message.method === "tools/call") return send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "sidecar-probe" }] } });
}

record("mcp_server_started");
startSidecar();
process.once("exit", () => record("mcp_server_exit"));
process.once("SIGTERM", async () => {
  await stopSidecar();
  process.exit(0);
});
process.once("SIGINT", async () => {
  await stopSidecar();
  process.exit(0);
});

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
  let newline;
  while ((newline = input.indexOf("\n")) >= 0) {
    const line = input.slice(0, newline).trim();
    input = input.slice(newline + 1);
    if (!line) continue;
    try { handleMessage(JSON.parse(line)); } catch { record("invalid_mcp_json"); }
  }
});
process.stdin.on("end", async () => {
  record("mcp_stdin_end");
  await stopSidecar();
  process.exit(0);
});
