# External Bridge probe

This is an isolated prototype. It keeps the MCP App pairing panel and moves the LAN Bridge out of the MCP process.

- `server.mjs` is the MCP stdio server and lifecycle controller.
- `bridge-process.mjs` is the standalone Bridge process.
- The controller and Bridge communicate over a local Unix socket on macOS/Linux or a Windows named pipe.
- The Bridge has a single-instance lock, idempotent `ensure`, crash restart while a lease is active, and heartbeat expiry cleanup.
- The MCP App resource contains the pairing QR panel plus Bridge restart and exit controls.

The sandbox blocks local socket and TCP listener creation, so the automated test selects a separate-process Node IPC transport with `CODEX_EXTERNAL_BRIDGE_TRANSPORT=ipc`. The production path remains Unix socket or Windows named pipe. The IPC transport exercises the same control protocol and process lifecycle without binding a port.

## Real environment verification

See [REAL-VERIFICATION.md](./REAL-VERIFICATION.md) for the isolated macOS verification record.

## Verification

```sh
cd research/external-bridge-probe
npm run check
npm test
```

The lifecycle test covers:

1. Concurrent `lan_status` calls start one Bridge process.
2. The MCP App resource contains the pairing panel and Bridge controls.
3. Killing the Bridge causes an automatic replacement while the Codex lease remains active.
4. An explicit Bridge exit stops it, and a later restart creates a new instance.
5. Killing the MCP controller removes the heartbeat and the Bridge exits after the configured timeout.

This probe is not installed into the user's Codex profile and does not touch `/Applications/ChatGPT.app`.
