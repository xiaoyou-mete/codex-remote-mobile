// Local launcher only. Keep all paths explicit. No profile or login item edits.
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isIPv4 } from 'node:net';

const { values: v } = parseArgs({
  options: {
    host: { type: 'string' },
    cert: { type: 'string' },
    key: { type: 'string' },
    port: { type: 'string' },
    queue: { type: 'boolean' },
  },
});
const args = [process.execPath, resolve('src/mac.mjs')];
if (v.host || v.cert || v.key) {
  if (!isIPv4(v.host || '') || !v.cert || !v.key)
    throw Error('Provide --host IP --cert FILE --key FILE');
  args.push('--host', v.host, '--cert', resolve(v.cert), '--key', resolve(v.key));
}
if (v.port) args.push('--port', v.port);
if (v.queue) args.push('--queue');
const folder = resolve('Codex Bridge.app/Contents');
mkdirSync(folder + '/MacOS', { recursive: true });
writeFileSync(
  folder + '/Info.plist',
  `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.codexlan.bridge</string>
<key>CFBundleName</key><string>Codex Bridge</string>
<key>CFBundleExecutable</key><string>Bridge</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
</dict></plist>
`,
);
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
writeFileSync(folder + '/MacOS/Bridge', '#!/bin/sh\nexec ' + args.map(quote).join(' ') + '\n');
chmodSync(folder + '/MacOS/Bridge', 0o700);
console.log('Built Codex Bridge.app. Uses Node and this project at their current paths.');
