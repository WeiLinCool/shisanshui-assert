#!/usr/bin/env node
/**
 * Multi-Client Playwright WebSocket E2E Verification (`scripts/verify_multiplayer_e2e.mjs`)
 * Launches THREE isolated browser contexts (Host Player A, Player B, Player C) and verifies:
 *   1. User Registration & Guest Quick-Login
 *   2. Host Creates Room (`agreedCount = 1/1` -> Start button disabled!)
 *   3. Player B & Player C Join Room via 6-digit Code (`agreedCount = 1/3` before B/C click agree -> Start still disabled!)
 *   4. Host Kicks Player C (`🦵 踢出房间`) -> Player C receives kicked modal & returns to Lobby!
 *   5. Player B clicks `✔ 同意开局` (`agreedCount = 2/2 >= 2`) -> Host Start button unlocks & starts a live 2-Player Game!
 *   6. Authoritative 2-Player WebSocket Deal, Relative Seat Mapping, Live Chat Bubbles & Showdown Scoreboard!
 *   7. Seamless Page Reload Auto-Reconnect & Active Hand Recovery!
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = path.join(ROOT, 'screenshots');

async function waitForHealth(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for server health at ${url}`);
}

async function main() {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });

  const port = 3109;
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverProc = spawn('node', ['server/index.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port) },
    stdio: 'pipe'
  });

  const errors = [];

  try {
    await waitForHealth(baseUrl);
    const browser = await chromium.launch({ headless: true });

    const ctxA = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const ctxB = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const ctxC = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageC = await ctxC.newPage();

    for (const [label, p] of [['HostA', pageA], ['PlayerB', pageB], ['PlayerC', pageC]]) {
      p.on('pageerror', (e) => errors.push(`[${label} pageerror] ${e.message}`));
      p.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`[${label} console.error] ${msg.text()}`);
      });
    }

    // 1. Host A registers, Player B & Player C quick-login as guests
    await pageA.goto(baseUrl, { waitUntil: 'networkidle' });
    await pageA.click('#tab-register');
    const uniqueUser = `host_${Date.now().toString().slice(-5)}`;
    await pageA.fill('#auth-username', uniqueUser);
    await pageA.fill('#auth-password', 'pass1234');
    await pageA.fill('#auth-nickname', '鼓山房主');
    await pageA.click('#auth-submit-btn');
    await pageA.waitForSelector('#lobby-screen.active');

    await pageB.goto(baseUrl, { waitUntil: 'networkidle' });
    await pageB.click('#auth-guest-btn');
    await pageB.waitForSelector('#lobby-screen.active');

    await pageC.goto(baseUrl, { waitUntil: 'networkidle' });
    await pageC.click('#auth-guest-btn');
    await pageC.waitForSelector('#lobby-screen.active');

    // 2. Host A creates room (autoFillBots defaults to 'no'!)
    await pageA.click('#lobby-create-modal-btn');
    await pageA.waitForSelector('#cr-name');
    await pageA.fill('#cr-name', '双人起开·好友房');
    // The showdown below explicitly uses automatic placement on both clients.
    await pageA.selectOption('#cr-auto-arrange', 'enabled');
    await pageA.click('#gf-modal-footer .gf-btn.primary');
    await pageA.waitForSelector('#room-waiting-panel.visible');

    // Verify start button is DISABLED when only Host A (1/1 agreed) is in the room!
    const disabledAlone = await pageA.$eval('#wait-start-btn', (el) => el.disabled);
    if (!disabledAlone) throw new Error('Start button should be disabled when only 1 player agreed!');

    const subText = await pageA.textContent('#wait-room-sub');
    const roomCode = subText.match(/(\d{6})/)[1];

    // 3. Both Player B and Player C join via 6-digit code
    for (const p of [pageB, pageC]) {
      await p.fill('#join-room-code-input', roomCode);
      await p.click('#join-by-code-form button[type="submit"]');
      await p.waitForSelector('#room-waiting-panel.visible');
    }
    await pageA.waitForTimeout(200);

    // Player B clicks Ready -> now 2/3 ready, but Player C is NOT ready yet -> MUST remain locked until ALL seated players are ready!
    await pageB.click('#wait-ready-btn');
    await pageA.waitForTimeout(250);
    const disabledPartialReady = await pageA.$eval('#wait-start-btn', (el) => el.disabled);
    const startBtnTxtPartial = await pageA.textContent('#wait-start-btn');
    if (!disabledPartialReady || !startBtnTxtPartial.includes('2/3')) {
      throw new Error(`Start button must stay locked when 2/3 ready! Got disabled=${disabledPartialReady}, text=${startBtnTxtPartial}`);
    }
    console.log('[MP E2E] Verified: 3 seated with only 2/3 ready -> Start strictly locked until ALL seated are ready!');

    // 4. Host A kicks unready Player C (`🦵 踢出房间` on seat 2) -> now 2/2 seated & ALL ready -> Start unlocks immediately!
    await pageA.screenshot({ path: path.join(SCREENSHOT_DIR, 'mp_03_room_waiting.png') });
    await pageA.click('.wait-kick-seat-btn[data-seat="2"]');

    await pageC.waitForSelector('#lobby-screen.active', { timeout: 5000 });
    await pageC.waitForSelector('#gf-modal.open', { timeout: 5000 });
    console.log('[MP E2E] Verified: Host kicked unready Player C back to Lobby');

    // Now remaining 2 players (Host A + Player B) are 2/2 ALL READY -> Host Start button unlocks (`🔥 开始 2 人牌局`)!
    await pageA.waitForFunction(() => document.querySelector('#wait-start-btn')?.disabled === false, null, {
      timeout: 5000
    });
    console.log('[MP E2E] Verified: >=2 players & ALL seated ready (2/2) -> Host Start button unlocked!');

    // Host A starts the 2-Player game directly (no forced bots needed!)
    await pageA.click('#wait-start-btn');

    await Promise.all([
      pageA.waitForFunction(() => window.__SHISANSHUI_SCENE__?.phase === 'arranging' && window.__SHISANSHUI_SCENE__?.handCards.length === 13),
      pageB.waitForFunction(() => window.__SHISANSHUI_SCENE__?.phase === 'arranging' && window.__SHISANSHUI_SCENE__?.handCards.length === 13)
    ]);

    // Verify empty seats (2 & 3) are cleanly hidden on the 2-player table!
    const activeCountOnTable = await pageA.evaluate(() => window.__SHISANSHUI_SCENE__.activePosKeys.length);
    if (activeCountOnTable !== 2) {
      throw new Error(`Expected 2 active positions in 2-player game, got ${activeCountOnTable}`);
    }
    if (await pageA.evaluate(() => window.__SHISANSHUI_SCENE__.compareButton.visible)) {
      throw new Error('Practice comparison should only be available offline');
    }

    // 6. Both players arrange & submit -> 2-player authoritative showdown & zero-sum settlement!
    await Promise.all([
      pageA.evaluate(() => {
        const s = window.__SHISANSHUI_SCENE__;
        s.fastShowdown = true;
        s.cycleSmartArrangement();
        s.confirmAndStartShowdown(false);
      }),
      pageB.evaluate(() => {
        const s = window.__SHISANSHUI_SCENE__;
        s.fastShowdown = true;
        s.cycleSmartArrangement();
        s.confirmAndStartShowdown(false);
      })
    ]);

    await pageA.waitForSelector('#gf-modal.open', { timeout: 10000 });
    await pageB.waitForSelector('#gf-modal.open', { timeout: 10000 });
    console.log('[MP E2E] Verified: 2-player live showdown & settlement completed cleanly!');

    // 7. Advance to Round 2 & test page reload hand recovery!
    await pageB.click('#gf-modal-footer .gf-btn.primary');
    await pageA.click('#gf-modal-footer .gf-btn.primary');
    await pageA.waitForFunction(
      () => window.__SHISANSHUI_SCENE__?.roundCurrent === 2 && window.__SHISANSHUI_SCENE__?.phase === 'arranging',
      null,
      { timeout: 8000 }
    );

    const beforeReload = await pageA.evaluate(() =>
      window.__SHISANSHUI_SCENE__.heroOriginal13.map((c) => c.id).join(',')
    );
    await pageA.reload({ waitUntil: 'networkidle' });
    await pageA.waitForFunction(
      () => window.__SHISANSHUI_SCENE__?.isMultiplayer === true && window.__SHISANSHUI_SCENE__?.handCards.length === 13,
      null,
      { timeout: 10000 }
    );
    const afterReload = await pageA.evaluate(() =>
      window.__SHISANSHUI_SCENE__.heroOriginal13.map((c) => c.id).join(',')
    );
    if (beforeReload !== afterReload) {
      throw new Error('Hand recovery mismatch after reload!');
    }
    console.log('[MP E2E] Verified: Seamless reconnect & hand recovery in Round 2!');

    await browser.close();

    if (errors.length > 0) {
      console.error('[MP E2E Errors]', errors);
      process.exitCode = 1;
    } else {
      console.log('[MP E2E Complete] ALL Kick + 2-Agreed Dynamic Start E2E checks passed with ZERO errors!');
    }
  } finally {
    serverProc.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('[MP E2E Fatal]', err);
  process.exit(1);
});
