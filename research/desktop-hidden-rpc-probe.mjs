import {readFileSync} from 'node:fs';

const asarPath = process.argv[2] ?? '/Applications/ChatGPT.app/Contents/Resources/app.asar';
const bytes = readFileSync(asarPath);
const headerLength = bytes.readUInt32LE(12);
const header = JSON.parse(bytes.subarray(16, 16 + headerLength).toString('utf8'));

function findEntry(tree, suffix, prefix = '') {
  for (const [name, entry] of Object.entries(tree)) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (entry.files) {
      const found = findEntry(entry.files, suffix, path);
      if (found) return found;
    } else if (path.endsWith(suffix)) {
      return {path, entry};
    }
  }
  return null;
}

function readEntry(found) {
  const offset = 16 + headerLength + Number(found.entry.offset);
  return bytes.subarray(offset, offset + found.entry.size).toString('utf8');
}

const host = findEntry(header.files, '/app-server-host.js');
const bootstrap = findEntry(header.files, '/early-bootstrap-601-25fd1694ab86a9a9.js');
if (!host || !bootstrap) throw new Error('Expected Desktop bundles were not found');

const hostText = readEntry(host);
const bootstrapText = readEntry(bootstrap);
const checks = {
  hostWorkerMessageSchema: ['bootstrap', 'open-connection', 'connection-window', 'admit', 'retire']
    .every(value => hostText.includes(`type:eK.hj("${value}")`)) && hostText.includes('eK.tX(["renderer","revoke"])'),
  workerUsesMessagePort: hostText.includes('process.parentPort.on("message"'),
  utilityExposesOpenConnection: bootstrapText.includes('openConnection(e,t)'),
  utilityExposesAdmit: bootstrapText.includes('async admit(e,t,r)'),
  utilityControlOpensSecondClient: hostText.includes('openClient(){'),
  utilityUsesMessageChannelMain: bootstrapText.includes('new i.MessageChannelMain'),
  noLocalListenInUtility: !hostText.includes('net.createServer(') && !hostText.includes('http.createServer('),
};

console.log(JSON.stringify({asarPath, hostBundle: host.path, bootstrapBundle: bootstrap.path, checks}, null, 2));
if (Object.values(checks).some(value => value !== true)) process.exitCode = 1;
