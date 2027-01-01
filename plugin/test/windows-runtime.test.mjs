import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveCodex } from '../plugins/codex-lan-companion/lib/config.mjs';

test('the MCP manifest uses a cross-platform Node launcher', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../plugins/codex-lan-companion/mcp.json', import.meta.url), 'utf8'),
  );
  const server = manifest.mcpServers.codex_lan_companion;
  assert.equal(server.command, 'node');
  assert.deepEqual(server.args, ['${PLUGIN_ROOT}/server.mjs']);
});

test('Windows Codex discovery accepts semicolon PATH and codex.cmd', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lan-windows-runtime-'));
  const fake = join(dir, 'codex.cmd');
  writeFileSync(fake, '@echo off\r\n');
  chmodSync(fake, 0o755);
  try {
    assert.equal(resolveCodex({}, { platform: 'win32', env: { PATH: `${dir};C:\\Windows\\System32` } }), fake);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
