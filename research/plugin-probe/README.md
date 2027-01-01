# Codex local plugin lifecycle probe

This plugin starts a local stdio MCP process and writes only lifecycle records to
`/private/tmp/codex-plugin-probe-events.ndjson`. It does not access Codex history,
listen on a network port, call tools, or start an App Server.

The test uses a separate `CODEX_HOME` directory under `/private/tmp`. It must not
be registered in the normal user configuration.

## Verification result

On this Mac with Codex CLI `0.180.0-alpha.5.1`:

- Installing and enabling the plugin did not start the probe during App Server initialization.
- Creating a thread triggered `mcpServer/startupStatus/updated` with `starting`, then `ready`.
- The probe recorded PID `6519`, `server/discover`, `initialize`, `notifications/initialized`, and `tools/list`.
- Stopping the isolated App Server produced `stdin-end` and `exit`, and the probe process disappeared.

The current plugin lifecycle starts the local MCP process when a thread initializes its MCP
servers. It does not start the process at the moment the Codex application itself opens.

An unmodified Desktop copy was also launched from `/private/tmp/CodexPluginProbe.app` with the
same isolated plugin home. Desktop loaded the local plugin inventory and started its own stdio
App Server, but the probe log received no new `started` record during application startup. The
MCP process appeared only after a thread was created in the App Server test.

The bundled `SessionStart` hook was included in the probe package. It did not run in the raw
App Server protocol test, and an unauthenticated `codex exec` could not reach a session. The
public lifecycle event is session-scoped, so it cannot be used as an application-icon startup
callback based on this test.

The command uses this Mac's absolute Node path for the test. A distributable plugin should
bundle a runtime or use a supported executable available in the target environment.
