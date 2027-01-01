import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const absolute = (v) => (typeof v === 'string' && isAbsolute(v) ? v : undefined);
const invalid = (message) => Object.assign(new Error(message), { code: 'CONFIG_INVALID' });

export function defaultConfigPath(env = process.env) {
  return env.CODEX_LAN_CONFIG || join(homedir(), '.codex-lan', 'companion.json');
}

// The file is the reliable source: a desktop application starts plugins with
// its launch environment rather than the shell profile. Environment values
// are for tests and command-line use and take precedence over the file.
export function loadConfig({
  env = process.env,
  path = defaultConfigPath(env),
  read = (p) => readFileSync(p, 'utf8'),
} = {}) {
  let file = {};
  if (path) {
    let text;
    try {
      text = read(path);
    } catch (e) {
      if (e.code !== 'ENOENT')
        throw Object.assign(new Error(`Cannot read ${path}: ${e.message}`), { code: 'CONFIG_UNREADABLE' });
    }
    if (text !== undefined) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw invalid(`Invalid JSON in ${path}`);
      }
      if (!isRecord(parsed)) throw invalid(`Expected an object in ${path}`);
      file = parsed;
    }
  }
  const pick = (key, envKey) => env[envKey] ?? file[key];
  const port = pick('port', 'CODEX_LAN_PORT');
  const allowHttpRaw = pick('allowHttp', 'CODEX_LAN_ALLOW_HTTP');
  if (allowHttpRaw !== undefined && typeof allowHttpRaw !== 'boolean' && allowHttpRaw !== 'true' && allowHttpRaw !== 'false')
    throw invalid('allowHttp must be a boolean');
  const config = {
    path,
    host: pick('host', 'CODEX_LAN_HOST') ?? '127.0.0.1',
    port: port === undefined ? 8787 : port,
    allowHttp: allowHttpRaw === true || allowHttpRaw === 'true',
    cert: absolute(pick('cert', 'CODEX_LAN_CERT')),
    key: absolute(pick('key', 'CODEX_LAN_KEY')),
    cwd: absolute(pick('cwd', 'CODEX_LAN_CWD')),
    codex: absolute(pick('codex', 'CODEX_LAN_CODEX')),
  };
  if (typeof config.host !== 'string' || !isIPv4(config.host)) throw invalid('host must be an IPv4 address');
  if (!/^\d{1,5}$/.test(String(config.port)) || Number(config.port) > 65535)
    throw invalid('port must be an integer from 0 to 65535');
  config.port = Number(config.port);
  if (!!config.cert !== !!config.key) throw invalid('cert and key must be set together');
  if (config.cwd) {
    let stat;
    try {
      stat = statSync(config.cwd);
    } catch {
      throw invalid(`cwd does not exist: ${config.cwd}`);
    }
    if (!stat.isDirectory()) throw invalid(`cwd is not a directory: ${config.cwd}`);
  }
  return config;
}

function isIPv4(value) {
  return /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(value) && value.split('.').every((n) => Number(n) <= 255);
}

// An explicit path is the only candidate, so a wrong setting fails loudly
// instead of silently launching another Codex. Otherwise PATH is searched,
// then the Codex CLI inside the macOS app.
export function resolveCodex(config, { env = process.env, platform = process.platform } = {}) {
  const candidates = [];
  if (config.codex) candidates.push(config.codex);
  else {
    const names = platform === 'win32' ? ['codex.exe', 'codex.cmd', 'codex'] : ['codex'];
    for (const dir of (env.PATH || '').split(platform === 'win32' ? ';' : delimiter)) {
      for (const name of names) if (dir) candidates.push(join(dir, name));
    }
    if (platform === 'darwin')
      candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
  }
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) {
        accessSync(candidate, constants.X_OK);
        return candidate;
      }
    } catch {}
  }
  return null;
}

// A LAN key must not be readable by other accounts on this Mac.
export function readTls({ cert, key }) {
  let stat;
  try {
    stat = statSync(key);
  } catch {
    throw Object.assign(new Error(`Cannot read TLS key: ${key}`), { code: 'TLS_UNREADABLE' });
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (process.platform !== 'win32' && (stat.uid !== uid || (stat.mode & 0o077) !== 0))
    throw Object.assign(new Error('TLS key must be owned by you and have mode 0600'), {
      code: 'TLS_KEY_TOO_OPEN',
    });
  try {
    return { cert: readFileSync(cert), key: readFileSync(key) };
  } catch (e) {
    throw Object.assign(new Error(`Cannot read TLS files: ${e.message}`), { code: 'TLS_UNREADABLE' });
  }
}
