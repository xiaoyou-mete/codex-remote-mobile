import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

function loadPathHelpers() {
  const source = readFileSync(new URL('../plugins/codex-lan-companion/public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('const normalizeSlashes =');
  const end = source.indexOf('function activeThreadCwd()', start);
  assert.ok(start >= 0 && end > start, 'path helpers must exist in app.js');

  const createElement = (tag, text = '', cls = '') => ({
    tag,
    text,
    className: cls,
    children: [],
    append(...nodes) {
      this.children.push(...nodes);
    },
  });

  return runInNewContext(
    `${source.slice(start, end)}
     ({ formatDisplayPath, splitDisplayPath, appendFormattedPath })`,
    {
      create: createElement,
    },
  );
}

function loadLatestTurnChanges() {
  const source = readFileSync(new URL('../plugins/codex-lan-companion/public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function collectLatestTurnChanges()');
  const end = source.indexOf('function renderAggregatedChanges()', start);
  assert.ok(start >= 0 && end > start, 'latest-turn file change collector must exist in app.js');

  const changes = runInNewContext(
    `${source.slice(start, end)}
     ({ collectLatestTurnChanges })`,
    {
      turns: new Map([
        [
          'old-turn',
          {
            itemOrder: ['old-file'],
            items: new Map([
              ['old-file', { type: 'fileChange', changes: [{ path: 'old.js', diff: '-old' }] }],
            ]),
          },
        ],
        [
          'latest-turn',
          {
            itemOrder: ['latest-file', 'latest-file-update'],
            items: new Map([
              ['latest-file', { type: 'fileChange', changes: [{ path: 'current.js', diff: '-before' }] }],
              [
                'latest-file-update',
                {
                  type: 'fileChange',
                  changes: [
                    { path: 'current.js', diff: '+after' },
                    { path: 'new.js', diff: '+new' },
                  ],
                },
              ],
            ]),
          },
        ],
      ]),
      turnOrder: ['old-turn', 'latest-turn'],
    },
  ).collectLatestTurnChanges();
  return Array.from(changes, ({ path, diff }) => ({ path, diff }));
}

test('formatDisplayPath shows relative path inside workspace and full path outside workspace', () => {
  const { formatDisplayPath } = loadPathHelpers();
  const ws = '/Volumes/FanXiangS500Pro/code_project/codex-romete-mobile';

  // Files inside current workspace -> relative path
  assert.equal(
    formatDisplayPath('/Volumes/FanXiangS500Pro/code_project/codex-romete-mobile/bridge/public/app.css', ws),
    'bridge/public/app.css',
  );
  assert.equal(
    formatDisplayPath('/Volumes/FanXiangS500Pro/code_project/codex-romete-mobile/plugin/package.json', ws + '/'),
    'plugin/package.json',
  );
  assert.equal(
    formatDisplayPath('/Volumes/FanXiangS500Pro/code_project/codex-romete-mobile/README.md', ws),
    'README.md',
  );

  // Files outside current workspace -> full path preserved
  assert.equal(
    formatDisplayPath('/private/tmp/verify-codexlan-video-ui.mjs', ws),
    '/private/tmp/verify-codexlan-video-ui.mjs',
  );
  assert.equal(
    formatDisplayPath('/Users/apple/dev/code/other-repo/index.js', '/Users/apple/dev/code/other'),
    '/Users/apple/dev/code/other-repo/index.js',
    'must not strip sibling directory with shared prefix',
  );

  // macOS /private/{tmp,var,etc} symlink aliases
  assert.equal(
    formatDisplayPath('/private/tmp/demo-ws/src/index.mjs', '/tmp/demo-ws'),
    'src/index.mjs',
  );
  assert.equal(
    formatDisplayPath('/tmp/demo-ws/src/index.mjs', '/private/tmp/demo-ws'),
    'src/index.mjs',
  );
  assert.equal(
    formatDisplayPath('/private/tmp/outside.mjs', '/tmp/demo-ws'),
    '/private/tmp/outside.mjs',
  );

  // Already relative paths and dot segments
  assert.equal(formatDisplayPath('bridge/public/app.js', ws), 'bridge/public/app.js');
  assert.equal(formatDisplayPath('./bridge/public/app.js', ws), 'bridge/public/app.js');
  assert.equal(
    formatDisplayPath('/Users/apple/proj/a/../b/file.ts', '/Users/apple/proj'),
    'b/file.ts',
  );
  assert.equal(
    formatDisplayPath('/Users/apple/proj/../other/file.ts', '/Users/apple/proj'),
    '/Users/apple/proj/../other/file.ts',
  );

  // Windows paths (case-insensitive drive & path matching)
  assert.equal(
    formatDisplayPath('c:\\Users\\dev\\repo\\src\\app.ts', 'C:\\Users\\dev\\repo'),
    'src/app.ts',
  );
  assert.equal(
    formatDisplayPath('D:\\external\\script.ps1', 'C:\\Users\\dev\\repo'),
    'D:\\external\\script.ps1',
  );

  // Missing or root workspace keeps full path
  assert.equal(formatDisplayPath('/etc/hosts', ''), '/etc/hosts');
  assert.equal(formatDisplayPath('/etc/hosts', '/'), '/etc/hosts');
});

test('splitDisplayPath and appendFormattedPath separate muted directory and bold filename like desktop', () => {
  const { splitDisplayPath, appendFormattedPath } = loadPathHelpers();

  assert.deepEqual({ ...splitDisplayPath('bridge/public/app.css') }, {
    dir: 'bridge/public/',
    name: 'app.css',
  });
  assert.deepEqual({ ...splitDisplayPath('/private/tmp/verify-codexlan-video-ui.mjs') }, {
    dir: '/private/tmp/',
    name: 'verify-codexlan-video-ui.mjs',
  });
  assert.deepEqual({ ...splitDisplayPath('README.md') }, {
    dir: '',
    name: 'README.md',
  });

  const nodes = [];
  appendFormattedPath({ append: (...items) => nodes.push(...items) }, 'plugin/test/video-preview.test.mjs');
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].className, 'file-path-dir');
  assert.equal(nodes[0].text, 'plugin/test/');
  assert.equal(nodes[1].className, 'file-path-name');
  assert.equal(nodes[1].text, 'video-preview.test.mjs');
});

test('file changes only aggregate the latest turn', () => {
  const changes = loadLatestTurnChanges();

  assert.deepEqual(
    changes.map((change) => [change.path, change.diff]),
    [
      ['current.js', '+after'],
      ['new.js', '+new'],
    ],
  );
});
