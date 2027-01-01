// Rebuild and reinstall the local plugin so Codex does not keep using an old
// copy from ~/.codex/plugins/cache.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncPluginCache } from './sync-plugin-cache.mjs';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const marketplace = JSON.parse(readFileSync(resolve(pluginRoot, '.agents/plugins/marketplace.json'), 'utf8'));
const plugin = JSON.parse(readFileSync(resolve(pluginRoot, 'plugins/codex-lan-companion/plugin.json'), 'utf8'));
const marketplaceName = marketplace.name;
const pluginName = plugin.name;

function findCodex() {
  const candidates = [
    process.env.CODEX_BIN,
    process.env.CODEX_PATH,
    process.platform === 'darwin' ? '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' : null,
    'codex',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'codex' || existsSync(candidate)) return candidate;
  }
  throw new Error('Codex CLI not found. Set CODEX_BIN to the Codex executable path.');
}

const codex = findCodex();
const useShell = process.platform === 'win32';

function run(command, args, { allowFailure = false } = {}) {
  const result = spawnSync(command, args, { cwd: pluginRoot, stdio: 'inherit', shell: useShell });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`);
  }
  return result.status === 0;
}

function capture(command, args) {
  const result = spawnSync(command, args, { cwd: pluginRoot, encoding: 'utf8', shell: useShell });
  if (result.error || result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function build() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  run(npm, ['run', 'build']);
}

function ensureMarketplace() {
  const current = capture(codex, ['plugin', 'marketplace', 'list', '--json']);
  const existing = current?.marketplaces?.find((entry) => entry.name === marketplaceName);
  if (!existing) {
    run(codex, ['plugin', 'marketplace', 'add', pluginRoot]);
    return;
  }
  if (resolve(existing.root || '') !== pluginRoot) {
    run(codex, ['plugin', 'marketplace', 'remove', marketplaceName]);
    run(codex, ['plugin', 'marketplace', 'add', pluginRoot]);
  }
}

function removeInstalled() {
  const installed = capture(codex, ['plugin', 'list', '--json']);
  const pluginId = `${pluginName}@${marketplaceName}`;
  const present = installed?.installed?.some((entry) => entry.pluginId === pluginId);
  if (present) run(codex, ['plugin', 'remove', pluginId]);
  else run(codex, ['plugin', 'remove', pluginId], { allowFailure: true });
}

try {
  if (!process.argv.includes('--skip-build')) build();
  syncPluginCache();
  removeInstalled();
  ensureMarketplace();
  run(codex, ['plugin', 'add', `${pluginName}@${marketplaceName}`]);
  console.log(`Installed ${pluginName}@${plugin.version} from ${pluginRoot}`);
  console.log('Fully quit and reopen Codex before testing the updated panel.');
} catch (error) {
  console.error(`Local plugin install failed: ${error.message}`);
  process.exitCode = 1;
}
