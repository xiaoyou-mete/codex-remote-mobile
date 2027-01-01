import { appendFileSync } from "node:fs";

const logPath = process.env.CODEX_PLUGIN_PROBE_LOG || "/private/tmp/codex-plugin-probe-events.ndjson";

function record(event, extra = {}) {
  try {
    appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...extra })}\n`);
  } catch {
    // The probe must stay harmless if its temporary log path is unavailable.
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

record("started", { argv: process.argv.slice(2) });
process.once("exit", (code) => record("exit", { code }));
process.once("SIGTERM", () => {
  record("sigterm");
  process.exit(0);
});
process.once("SIGINT", () => {
  record("sigint");
  process.exit(0);
});

let input = "";
function handleMessageText(messageText) {
  let message;
  try {
    message = JSON.parse(messageText);
  } catch {
    record("invalid-json");
    return;
  }
  record("message", { method: message.method || null, id: message.id ?? null });
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion || "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "codex-plugin-probe", version: "0.0.1" },
      },
    });
  } else if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [] } });
  } else if (message.method === "tools/call") {
    send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: "probe" }] } });
  } else if (message.method === "server/discover") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
  while (true) {
    const separator = input.indexOf("\r\n\r\n");
    if (separator < 0) {
      const newline = input.indexOf("\n");
      if (newline < 0) break;
      const line = input.slice(0, newline).trim();
      input = input.slice(newline + 1);
      if (line) handleMessageText(line);
      continue;
    }
    const headers = input.slice(0, separator);
    const lengthMatch = headers.match(/(?:^|\r\n)Content-Length:\s*(\d+)/i);
    if (!lengthMatch) {
      record("invalid-headers");
      input = input.slice(separator + 4);
      continue;
    }
    const length = Number(lengthMatch[1]);
    const bodyStart = separator + 4;
    if (Buffer.byteLength(input.slice(bodyStart), "utf8") < length) break;
    const body = input.slice(bodyStart);
    const messageText = Buffer.from(body, "utf8").subarray(0, length).toString("utf8");
    input = Buffer.from(body, "utf8").subarray(length).toString("utf8");
    handleMessageText(messageText);
  }
});
process.stdin.on("end", () => {
  record("stdin-end");
  process.exit(0);
});
