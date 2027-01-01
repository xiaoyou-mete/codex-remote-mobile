import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { demo } from '../src/demo.mjs';
import { DesktopReader, DesktopSnapshots } from '../src/desktop-reader.mjs';
import { MobileGateway } from '../src/gateway.mjs';

const lab = await demo();
let browser;
try {
  function completed() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('No terminal event')), 10000);
      function receive(m) {
        if (m.method !== 'turn/completed') return;
        lab.owner.off('notification', receive);
        clearTimeout(timer);
        resolve(m.params.turn.status);
      }
      lab.owner.on('notification', receive);
    });
  }
  const finished = completed();
  lab.owner.respond(lab.pending.id, { decision: 'cancel' });
  assert.equal(await finished, 'interrupted');
  const idle = completed();
  await lab.owner.request('turn/start', {
    threadId: lab.threadId,
    input: [{ type: 'text', text: '确认空闲', text_elements: [] }],
  });
  assert.equal(await idle, 'completed');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  for (const queue of [false, true]) {
    const reader = new DesktopReader({ home: lab.dir, codexHome: lab.dir, queue });
    const bridge = new DesktopSnapshots(reader, lab.threadId);
    const gateway = new MobileGateway(bridge);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    page.setDefaultTimeout(12000);
    try {
      await reader.connect();
      await bridge.attachThread(lab.threadId);
      await gateway.listen();
      await page.goto(gateway.pairingLink());
      await page.getByText('在线', { exact: true }).waitFor();
      assert.equal(await page.locator('#compose').isVisible(), queue);
      assert(!(await page.locator('#stop').isVisible()));
      assert(!(await page.locator('#bell').isVisible()));
      const prefix = '/api/threads/' + lab.threadId;
      for (const path of [
        '/api/approvals/fake',
        prefix + '/messages',
        prefix + '/steer',
        prefix + '/interrupt',
        ...(queue ? [] : [prefix + '/queue']),
      ]) {
        const status = await page.evaluate(
          async (p) =>
            (
              await fetch(p, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
              })
            ).status,
          path,
        );
        assert.equal(status, 403);
      }
      if (!queue) {
        console.log('PASS: read-only mobile UI and write rejection');
        continue;
      }
      const seen = new Set();
      lab.owner.on('notification', (m) => {
        if (m.params?.threadId === lab.threadId) seen.add(m.method);
      });
      page.on('dialog', (dialog) => dialog.accept());
      await page.locator('#message').fill('手机排队测试');
      const start = Date.now();
      await page.locator('#send').click();
      await page.getByText('已入队 · 以会话中的新消息为准').waitFor();
      await page
        .getByText('手机排队测试', { exact: true })
        .waitFor({ timeout: 23000 })
        .catch(async (e) => {
          console.log(
            'owner events',
            Array.from(seen),
            'items',
            bridge.last?.turns.map((t) => t.items.map((i) => i.type)),
          );
          throw e;
        });
      await page.getByText(/来自本机模拟模型/).waitFor({ timeout: 15000 });
      assert(seen.has('turn/started') && seen.has('turn/completed'));
      console.log(
        'PASS: original process completed mobile follow-up, browser saw reply in',
        Date.now() - start,
        'ms',
      );
    } finally {
      await page.close();
      await gateway.close();
      await reader.close();
    }
  }
} finally {
  await browser?.close();
  await lab.close();
}
