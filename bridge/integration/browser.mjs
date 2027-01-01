import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

const child = spawn(process.execPath, ['src/main.mjs', '--demo', '--port', '0'], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
});
const closed = once(child, 'exit');
const lines = createInterface({ input: child.stdout });
let browser;
try {
  let link;
  for await (const line of lines) {
    if (line.startsWith('http://127.0.0.1:')) {
      link = line;
      break;
    }
  }
  assert(link, 'No pairing link');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(link);
  await page.locator('.approval').waitFor();
  assert(!page.url().includes('pair='));
  assert((await page.locator('.approval').innerText()).includes('/usr/bin/true'));
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  if (process.env.BRIDGE_DEMO_SCREENSHOT)
    await page.screenshot({ path: process.env.BRIDGE_DEMO_SCREENSHOT, fullPage: true });
  await page.reload();
  await page.getByText('取消本轮', { exact: true }).click();
  await page.locator('.approval').waitFor({ state: 'detached' });
  await page.getByText('已中断', { exact: true }).waitFor();
  await page.locator('#message').fill('手机追问');
  await page.locator('#send').click();
  await page.getByText('已收到消息。手机和 Codex 的连接正常，可以继续追问。', { exact: true }).waitFor();
  await page.getByText('已完成', { exact: true }).waitFor();
  await page.reload();
  await page.getByText('手机追问', { exact: true }).waitFor();
  assert.equal(await page.locator('.approval').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: Chrome 390x844 / pair / refresh pending / cancel / live reply / refresh history');
} finally {
  await browser?.close();
  if (child.exitCode === null) child.kill('SIGTERM');
  await closed;
}
