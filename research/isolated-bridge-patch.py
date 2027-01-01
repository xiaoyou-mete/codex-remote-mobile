#!/usr/bin/env python3
import json
import hashlib
import re
import struct
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "isolated" / "ChatGPT-Bridge.app" / "Contents" / "Resources" / "app.asar"
BACKUP = APP.with_suffix(".orig.asar")
OUT = APP.with_suffix(".patched.asar")

DEBUG_HELPER = r'''function codexIsolatedDebugBridge(e){if("1"!==process.env.CODEX_BRIDGE_DEBUG||globalThis.__codexIsolatedDebugBridge)return;globalThis.__codexIsolatedDebugBridge=!0;let t=process.getBuiltinModule?process.getBuiltinModule("node:net"):eval("require")("node:net"),r=process.getBuiltinModule?process.getBuiltinModule("node:fs"):eval("require")("fs"),n=process.env.CODEX_BRIDGE_SOCKET||"/private/tmp/codex-bridge-isolated.sock",i=e.openClient(),s=new Set,o=t.createServer(e=>{let t="";let r=r=>{try{e.write(JSON.stringify(r)+"\n")}catch{}},n=async n=>{if(!n||typeof n!=="object")return;if("hello"===n.type)return r({type:"hello",ok:!0,capabilities:["request","subscribe","approval"]});if("request"===n.type){try{let e=await i.sendRequest(n.method,n.params);r({type:"response",id:n.id??null,ok:!0,result:e})}catch(e){r({type:"response",id:n.id??null,ok:!1,error:String(e?.message??e)})}return}if("approval"===n.type){try{let e=n.threadId,t=n.requestId;if("item/commandExecution/requestApproval"===n.method)await i.replyWithCommandExecutionApprovalDecision(e,t,n.decision);else if("item/fileChange/requestApproval"===n.method)await i.replyWithFileChangeApprovalDecision(e,t,n.decision);else if("item/permissions/requestApproval"===n.method)await i.replyWithPermissionsRequestApprovalResponse(e,t,n.response??{permissions:{},scope:"turn"});else if("item/tool/requestUserInput"===n.method)await i.replyWithUserInputResponse(e,t,n.response??{answers:{}});else if("item/tool/requestOptionPicker"===n.method)await i.replyWithOptionPickerResponse(e,t,n.response??{action:"dismiss",selection:null});else throw Error("Unsupported approval method");r({type:"approvalResponse",id:n.id??null,ok:!0})}catch(e){r({type:"approvalResponse",id:n.id??null,ok:!1,error:String(e?.message??e)})}return}if("subscribe"===n.type){try{let e=n.methods??["turn/started","turn/completed","item/started","item/completed","item/agentMessage/delta","item/commandExecution/outputDelta","item/commandExecution/requestApproval","item/fileChange/requestApproval","item/permissions/requestApproval","item/tool/requestUserInput","thread/status/changed","serverRequest/resolved"],t=n.threadId?{threadId:n.threadId}:{};let u=i.subscribe({type:"notification",methods:e,...t,listener:e=>r({type:"event",event:e})});s.add(u),r({type:"subscribed",ok:!0})}catch(e){r({type:"subscribed",ok:!1,error:String(e?.message??e)})}return}if("close"===n.type){for(let e of s)try{e[Symbol.dispose]?.()??e.unsubscribe?.()}catch{}e.end()}};e.on("data",e=>{t+=e.toString();let o;for(;(o=t.indexOf("\n"))>=0;){let i=t.slice(0,o);t=t.slice(o+1);try{n(JSON.parse(i))}catch(e){r({type:"error",error:String(e?.message??e)})}}}),e.on("close",()=>{for(let e of s)try{e[Symbol.dispose]?.()??e.unsubscribe?.()}catch{}s.clear()})});s.add(o),o.listen(n,()=>{try{r.chmodSync(n,384),r.writeFileSync(n+".ready",String(process.pid))}catch{}}),globalThis.__codexIsolatedDebugServer={server:o,client:i,sockets:s}}'''

def parse_asar(path):
    data = path.read_bytes()
    words = struct.unpack_from('<4I', data, 0)
    header_len = words[3]
    header = json.loads(data[16:16 + header_len].decode())
    base = 16 + header_len
    return data, header, base

def walk(tree, prefix=''):
    for name, entry in tree.items():
        path = f'{prefix}/{name}' if prefix else name
        if 'files' in entry:
            yield from walk(entry['files'], path)
        else:
            yield path, entry

def get_entry(header, wanted):
    for path, entry in walk(header['files']):
        if path == wanted:
            return entry
    raise KeyError(wanted)

def patch_sources(data, header, base):
    replacements = {}
    bootstrap_path = '.vite/build/early-bootstrap-601-25fd1694ab86a9a9.js'
    host_path = '.vite/build/app-server-host.js'
    b = get_entry(header, bootstrap_path)
    bpos = base + int(b['offset'])
    btext = data[bpos:bpos + b['size']].decode()
    marker = 'let P=new class{'
    if marker not in btext:
        raise RuntimeError('managerUtility marker missing')
    btext = btext.replace(marker, DEBUG_HELPER + marker, 1)
    old = 'let r=await c.initialize(t);return o.throwIfAborted(),{control:r,exit:o,'
    new = 'let r=await c.initialize(t);codexIsolatedDebugBridge(r),o.throwIfAborted(),{control:r,exit:o,'
    if old not in btext:
        raise RuntimeError('admit return marker missing')
    btext = btext.replace(old, new, 1)
    replacements[bootstrap_path] = btext.encode()

    # Add a harmless marker for auditability. Runtime bridge is in the main bundle.
    h = get_entry(header, host_path)
    hpos = base + int(h['offset'])
    htext = data[hpos:hpos + h['size']].decode()
    replacements[host_path] = htext.replace('//# sourceMappingURL=', '/* isolated bridge enabled */\n//# sourceMappingURL=', 1).encode()
    return replacements

def pack(data, header, base, replacements):
    offset = 0
    chunks = []

    def integrity(raw):
        block_size = 4 * 1024 * 1024
        blocks = [hashlib.sha256(raw[i:i + block_size]).hexdigest() for i in range(0, len(raw), block_size)]
        return {
            'algorithm': 'SHA256',
            'hash': hashlib.sha256(raw).hexdigest(),
            'blockSize': block_size,
            'blocks': blocks,
        }

    def rebuild(tree):
        nonlocal offset
        out = {}
        for name, entry in tree.items():
            if 'files' in entry:
                out[name] = {k: v for k, v in entry.items() if k != 'files'}
                out[name]['files'] = rebuild(entry['files'])
                continue
            path = None
            # caller fills this by walking with a stack
        return out
    def rebuild_with_prefix(tree, prefix=''):
        nonlocal offset
        out = {}
        for name, entry in tree.items():
            path = f'{prefix}/{name}' if prefix else name
            if 'files' in entry:
                x = {k: v for k, v in entry.items() if k != 'files'}
                x['files'] = rebuild_with_prefix(entry['files'], path)
                out[name] = x
            else:
                if entry.get('unpacked'):
                    out[name] = dict(entry)
                    continue
                raw = replacements.get(path)
                if raw is None:
                    oldpos = base + int(entry['offset'])
                    raw = data[oldpos:oldpos + entry['size']]
                metadata = {k: v for k, v in entry.items() if k not in ('size', 'offset', 'integrity')}
                metadata.update({'size': len(raw), 'offset': str(offset), 'integrity': integrity(raw)})
                out[name] = metadata
                chunks.append(raw)
                offset += len(raw)
        return out
    new_header = {'files': rebuild_with_prefix(header['files'])}
    raw_header = json.dumps(new_header, separators=(',', ':')).encode()
    pad = (-len(raw_header)) % 4
    raw_header += b' ' * pad
    header_len = len(raw_header)
    prefix = struct.pack('<4I', 4, header_len + 8, header_len + 4, header_len)
    OUT.write_bytes(prefix + raw_header + b''.join(chunks))

def update_asar_integrity():
    plist = APP.parents[1] / 'Info.plist'
    digest = hashlib.sha256(APP.read_bytes()[16:16 + struct.unpack_from('<4I', APP.read_bytes(), 0)[3]]).hexdigest()
    text = plist.read_text()
    pattern = r'(<key>Resources/app\.asar</key>\s*<dict>.*?<key>hash</key>\s*<string>)[0-9a-f]+(</string>)'
    updated, count = re.subn(pattern, rf'\g<1>{digest}\g<2>', text, count=1, flags=re.S)
    if count != 1:
        raise RuntimeError('Resources/app.asar integrity entry missing')
    plist.write_text(updated)
    return digest

def main():
    source = BACKUP if BACKUP.exists() else APP
    data, header, base = parse_asar(source)
    replacements = patch_sources(data, header, base)
    pack(data, header, base, replacements)
    if APP.exists():
        APP.unlink()
    OUT.replace(APP)
    if not BACKUP.exists():
        raise RuntimeError(f'missing original backup at {BACKUP}')
    digest = update_asar_integrity()
    print(f'patched {APP}, original at {BACKUP}, header hash {digest}')

if __name__ == '__main__':
    main()
