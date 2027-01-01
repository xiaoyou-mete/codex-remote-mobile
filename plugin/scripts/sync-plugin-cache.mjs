import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const marketplace = JSON.parse(readFileSync(resolve(pluginRoot, '.agents/plugins/marketplace.json'), 'utf8'));
const plugin = JSON.parse(readFileSync(resolve(pluginRoot, 'plugins/codex-lan-companion/plugin.json'), 'utf8'));

export function syncPluginCache({ codexHome = process.env.CODEX_HOME || join(homedir(), '.codex') } = {}) {
  const source = resolve(pluginRoot, 'plugins', plugin.name);
  const target = join(codexHome, 'plugins', 'cache', marketplace.name, plugin.name, plugin.version);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true, force: true });
  return target;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log('Synced plugin cache to ' + syncPluginCache());
}
