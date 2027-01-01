# Codex plugin-managed sidecar probe

This isolated plugin starts a child process from its local MCP server and supervises it.
The child writes only lifecycle records to `/private/tmp/codex-plugin-sidecar-events.ndjson`.
It has no network listener and does not read Codex sessions.

The test covers child start, restart after an external kill, and cleanup when the MCP host
closes stdin. The Codex host still decides when the local MCP server starts. This probe does
not claim an application-icon startup callback.

The isolated test produced the following lifecycle.

```text
mcp_server_started
sidecar_spawned childPid=48618
sidecar_started
sidecar_exit_seen childPid=48618
sidecar_spawned childPid=48785
sidecar_started
mcp_stdin_end
sidecar_stop_requested childPid=48785
sidecar_stopped childPid=48785
mcp_server_exit
```

Killing `48618` caused the supervisor to start `48785`. Closing the isolated App Server
caused the supervisor to terminate `48785` and exit. Launching the isolated Desktop app
without creating a thread produced no new sidecar record.
