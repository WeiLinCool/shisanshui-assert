import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { getRankInfoByRp, applyRankedRoundSettlement, MIN_RANK_RP } from '../src/engine/RankSystem.js';

const PORT = 3431;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const ARTIFACT_DIR = path.resolve('screenshots');

async function waitForHealth(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Server did not start in time');
}

async function run() {
  await fs.mkdir(ARTIFACT_DIR, { recursive: true });
  // Check 0: Unit check all 8 major tiers + promotion + floor
  assert.equal(getRankInfoByRp(800).name, '青铜 III');
  assert.equal(getRankInfoByRp(1000).name, '青铜 III');
  assert.equal(getRankInfoByRp(1050).name, '青铜 II');
  assert.equal(getRankInfoByRp(1250).name, '白银 III');
  assert.equal(getRankInfoByRp(1550).name, '黄金 III');
  assert.equal(getRankInfoByRp(1850).name, '铂金 III');
  assert.equal(getRankInfoByRp(2300).name, '钻石 III');
  assert.equal(getRankInfoByRp(2750).name, '雀坛大师');
  assert.equal(getRankInfoByRp(3100).name, '榕城宗师');
  assert.equal(getRankInfoByRp(3500).name, '闽江雀神');

  const dummyPromo = { rankedStats: { rp: 1040 } };
  const promoRes = applyRankedRoundSettlement(dummyPromo, { netWater: 12, isTopWinner: true, shotOthers: 1, playerCount: 4 });
  assert.equal(promoRes.promoted, true, 'Crossing 1050 RP should promote from 青铜 III to 青铜 II');
  assert.equal(promoRes.tierAfter.name, '青铜 II');

  const dummyFloor = { rankedStats: { rp: 805 } };
  const floorRes = applyRankedRoundSettlement(dummyFloor, { netWater: -30, isFoul: true, playerCount: 4 });
  assert.equal(floorRes.rpAfter, MIN_RANK_RP, 'RP must never drop below 800 floor');
  console.log('✅ Check 0: RankSystem 8 tiers, promotion & 800 RP floor verified');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shisanshui-ranked-v13-'));
  const usersFile = path.join(tmpDir, 'users.json');
  const feedbackFile = path.join(tmpDir, 'feedback.json');

  const srv = spawn('node', ['server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      SHISANSHUI_USERS_FILE: usersFile,
      SHISANSHUI_FEEDBACK_FILE: feedbackFile
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const errors = [];
  srv.stderr.on('data', (d) => errors.push(`SERVER_ERR: ${d.toString()}`));

  let browser;
  try {
    await waitForHealth();
    browser = await chromium.launch({ headless: true });

    const ctxA = await browser.newContext({ viewport: { width: 1366, height: 820 } });
    const ctxB = await browser.newContext({ viewport: { width: 1366, height: 820 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    for (const [label, p] of [['A', pageA], ['B', pageB]]) {
      p.on('pageerror', (e) => errors.push(`PAGE_${label}_ERR: ${e.message}`));
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(`CONSOLE_${label}_ERR: ${m.text()}`);
      });
    }

    await pageA.goto(BASE_URL, { waitUntil: 'networkidle' });
    await pageB.goto(BASE_URL, { waitUntil: 'networkidle' });

    // Login both real players
    await pageA.click('#auth-guest-btn');
    await pageA.waitForSelector('#lobby-screen.active', { state: 'visible' });
    await pageB.click('#auth-guest-btn');
    await pageB.waitForSelector('#lobby-screen.active', { state: 'visible' });
    await pageA.waitForTimeout(300);

    // Check 1: Lobby rank pill + Ranked Hall modal + Create Room auto-arrange lock
    const rankPillTxt = await pageA.locator('#lobby-user-rank').textContent();
    assert.match(rankPillTxt || '', /青铜 III.*1000/, 'Initial rank pill should show 青铜 III · 1000');

    await pageA.click('#lobby-ranked-btn');
    await pageA.waitForSelector('.rank-hero-card', { state: 'visible' });
    await pageA.screenshot({ path: path.join(ARTIFACT_DIR, 'v13_01_ranked_hall_modal.png') });

    // Check tiers tab
    await pageA.click('[data-rk-tab="tiers"]');
    await pageA.waitForSelector('.rank-tier-card', { state: 'visible' });
    const tierCount = await pageA.locator('.rank-tier-card').count();
    assert.equal(tierCount, 8, 'Should render all 8 major rank tiers');

    // Open Create Ranked Room from overview
    await pageA.click('[data-rk-tab="overview"]');
    await pageA.click('#rk-create-btn');
    await pageA.waitForSelector('#cr-match-type', { state: 'visible' });
    const createState = await pageA.evaluate(() => ({
      type: document.getElementById('cr-match-type').value,
      autoVal: document.getElementById('cr-auto-arrange').value,
      autoDisabled: document.getElementById('cr-auto-arrange').disabled
    }));
    assert.equal(createState.type, 'ranked');
    assert.equal(createState.autoVal, 'disabled');
    assert.equal(createState.autoDisabled, true, 'Auto-arrange dropdown MUST be locked in ranked room creation');
    await pageA.click('#gf-modal-close');
    console.log('✅ Check 1: Ranked Hall modal, 8 tiers & Create Ranked Room auto-arrange lock verified');

    // Check 2: Server-side tampering check (try creating ranked room with disableAutoArrange:false, try ADD_BOT & FILL_BOTS)
    await pageA.evaluate(() => {
      window.__LAST_ERR_MSGS__ = [];
      window.__WS_CLIENT__.on('ERROR_MSG', (p) => window.__LAST_ERR_MSGS__.push(p.message));
      window.__WS_CLIENT__.send('CREATE_ROOM', {
        name: '榕城排位巅峰桌',
        isRanked: true,
        gameMode: 'classic4',
        disableAutoArrange: false, // malicious attempt to enable auto-arrange!
        totalRounds: 5,
        baseStake: 1000
      });
    });
    await pageA.waitForSelector('#room-waiting-panel.visible', { state: 'visible' });

    const roomLockCheck = await pageA.evaluate(() => {
      const r = window.__AUTH_LOBBY_UI__?.currentRoom;
      return {
        isRanked: r?.isRanked,
        disableAutoArrange: r?.disableAutoArrange,
        addBotHidden: getComputedStyle(document.getElementById('wait-add-bot-btn')).display === 'none',
        fillBotsHidden: getComputedStyle(document.getElementById('wait-fill-bots-btn')).display === 'none',
        slotBotBtns: document.querySelectorAll('.wait-slot-bot-btn').length
      };
    });
    assert.equal(roomLockCheck.isRanked, true);
    assert.equal(roomLockCheck.disableAutoArrange, true, 'Server MUST force disableAutoArrange=true for ranked rooms');
    assert.equal(roomLockCheck.addBotHidden, true, 'Add Bot button MUST be hidden in ranked waiting room');
    assert.equal(roomLockCheck.fillBotsHidden, true, 'Fill Bots button MUST be hidden in ranked waiting room');
    assert.equal(roomLockCheck.slotBotBtns, 0, 'Empty seats MUST NOT offer +邀AI陪练 in ranked rooms');

    // Send raw ADD_BOT & FILL_BOTS & START_GAME (alone) directly over WS -> all MUST be rejected by server!
    await pageA.evaluate(() => {
      window.__WS_CLIENT__.send('ADD_BOT', {});
      window.__WS_CLIENT__.send('FILL_BOTS', {});
      window.__WS_CLIENT__.send('START_GAME', {});
    });
    await pageA.waitForFunction(() => (window.__LAST_ERR_MSGS__?.length || 0) >= 3);
    const errMsgs = await pageA.evaluate(() => window.__LAST_ERR_MSGS__);
    assert.ok(errMsgs.some((m) => m.includes('严禁添加 AI')), `Expected ADD_BOT rejection, got: ${errMsgs}`);
    assert.ok(errMsgs.some((m) => m.includes('严禁补满 AI')), `Expected FILL_BOTS rejection, got: ${errMsgs}`);
    assert.ok(errMsgs.some((m) => m.includes('2 名真实玩家')), `Expected solo START_GAME rejection, got: ${errMsgs}`);
    console.log('✅ Check 2: Strict server-side ban on AI bots & forced disableAutoArrange verified');

    // Check 3: Player B matches into Player A's ranked room via QUICK_MATCH_RANKED
    await pageB.waitForSelector('.room-card.ranked', { state: 'visible' });
    await pageB.evaluate(() => {
      window.__DEAL_LOG_B__ = null;
      window.__WS_CLIENT__.on('DEAL_CARDS', (p) => { window.__DEAL_LOG_B__ = p; });
      window.__WS_CLIENT__.send('QUICK_MATCH_RANKED', { gameMode: 'classic4' });
    });
    await pageA.evaluate(() => {
      window.__DEAL_LOG_A__ = null;
      window.__WS_CLIENT__.on('DEAL_CARDS', (p) => { window.__DEAL_LOG_A__ = p; });
    });
    await pageB.waitForSelector('#room-waiting-panel.visible', { state: 'visible' });
    await pageA.waitForFunction(() => window.__AUTH_LOBBY_UI__?.currentRoom?.seatedCount === 2);

    // Player B clicks ready
    await pageB.click('#wait-ready-btn');
    await pageA.waitForFunction(() => window.__AUTH_LOBBY_UI__?.currentRoom?.canStart === true);
    await pageA.screenshot({ path: path.join(ARTIFACT_DIR, 'v13_02_ranked_waiting_room.png') });

    // Player A starts ranked match
    await pageA.click('#wait-start-btn');
    await pageA.waitForFunction(() => Boolean(window.__DEAL_LOG_A__));
    await pageB.waitForFunction(() => Boolean(window.__DEAL_LOG_B__));

    const dealVerify = await pageA.evaluate(() => {
      const d = window.__DEAL_LOG_A__;
      const sc = window.__SHISANSHUI_SCENE__;
      // Try triggering auto-arrange -> must NOT place cards!
      sc?.cycleSmartArrangement();
      const placedAfterAuto =
        (sc?.tierSlots?.head?.filter((s) => s.card).length || 0) +
        (sc?.tierSlots?.mid?.filter((s) => s.card).length || 0) +
        (sc?.tierSlots?.tail?.filter((s) => s.card).length || 0);
      return {
        isRanked: d.isRanked,
        disableAutoArrange: d.disableAutoArrange,
        smartPlansLen: d.smartPlans?.length ?? -1,
        placedAfterAuto,
        autoBtnText: sc?.autoArrangeBtnTxt?.text
      };
    });
    assert.equal(dealVerify.isRanked, true);
    assert.equal(dealVerify.disableAutoArrange, true);
    assert.equal(dealVerify.smartPlansLen, 0, 'Server MUST send empty smartPlans in ranked mode');
    assert.equal(dealVerify.placedAfterAuto, 0, 'Auto-arrange MUST NOT place any cards in ranked mode');
    assert.match(dealVerify.autoBtnText || '', /排位禁自动/);
    console.log('✅ Check 3: Ranked deal received with ZERO smartPlans and strict manual-only arrange verified');

    // Player A manually submits valid 3/5/5 split, Player B surrenders so A wins decisively & B loses decisively
    await pageA.evaluate(() => {
      const h = window.__DEAL_LOG_A__.hand13;
      window.__WS_CLIENT__.send('SUBMIT_ARRANGEMENT', {
        head: h.slice(0, 3),
        mid: h.slice(3, 8),
        tail: h.slice(8, 13),
        useSpecial: false
      });
    });
    await pageB.evaluate(() => {
      window.__WS_CLIENT__.send('SURRENDER_ROUND', {});
    });

    // Wait for settlement modal on Player A
    await pageA.waitForSelector('#gf-modal.open #settle-open-rank-btn', { state: 'visible', timeout: 15000 });
    await pageB.waitForSelector('#gf-modal.open #settle-open-rank-btn', { state: 'visible', timeout: 15000 });

    const settleVerify = await Promise.all([
      pageA.evaluate(() => ({
        title: document.getElementById('gf-modal-title')?.textContent,
        rp: window.__WS_CLIENT__?.user?.rankInfo?.rp,
        games: window.__WS_CLIENT__?.user?.rankInfo?.games,
        wins: window.__WS_CLIENT__?.user?.rankInfo?.wins,
        myRk: window.__SHISANSHUI_SCENE__?.lastSettlement?.myRankChange
      })),
      pageB.evaluate(() => ({
        rp: window.__WS_CLIENT__?.user?.rankInfo?.rp,
        games: window.__WS_CLIENT__?.user?.rankInfo?.games,
        myRk: window.__SHISANSHUI_SCENE__?.lastSettlement?.myRankChange
      }))
    ]);

    assert.match(settleVerify[0].title || '', /排位赛/);
    assert.ok(settleVerify[0].rp > 1000, `Winner A RP should increase above 1000, got ${settleVerify[0].rp}`);
    assert.equal(settleVerify[0].games, 1);
    assert.equal(settleVerify[0].wins, 1);
    assert.ok(settleVerify[1].rp < 1000 && settleVerify[1].rp >= 800, `Loser B RP should drop below 1000 (>=800), got ${settleVerify[1].rp}`);
    assert.equal(settleVerify[1].games, 1);
    await pageA.screenshot({ path: path.join(ARTIFACT_DIR, 'v13_03_ranked_settlement_modal.png') });
    console.log(`✅ Check 4: Ranked settlement verified (Winner A: 1000 -> ${settleVerify[0].rp} RP, Loser B: 1000 -> ${settleVerify[1].rp} RP)`);

    // Check 5: Live Leaderboard modal + API + disk persistence
    await pageA.click('#settle-open-rank-btn');
    await pageA.waitForSelector('.rank-lb-table tbody tr', { state: 'visible' });
    const lbRows = await pageA.locator('.rank-lb-table tbody tr').count();
    assert.equal(lbRows, 2, 'Leaderboard should list both ranked players');
    await pageA.screenshot({ path: path.join(ARTIFACT_DIR, 'v13_04_ranked_leaderboard.png') });

    const lbApi = await (await fetch(`${BASE_URL}/api/ranked/leaderboard`)).json();
    assert.equal(lbApi.ok, true);
    assert.equal(lbApi.totalRankedPlayers, 2);
    assert.ok(lbApi.items[0].rp > lbApi.items[1].rp, 'Leaderboard must be sorted descending by RP');

    // Wait briefly for AuthStore debounced persist (300ms)
    await pageA.waitForTimeout(500);
    const savedUsers = JSON.parse(await fs.readFile(usersFile, 'utf8'));
    const rankedUsers = savedUsers.users.filter((u) => (u.rankedStats?.games || 0) > 0);
    assert.equal(rankedUsers.length, 2, 'Both players rankedStats must persist in users.json');
    console.log('✅ Check 5: Ranked leaderboard API, UI & users.json persistence verified');

    assert.equal(errors.length, 0, `Unexpected runtime errors: ${errors.join('; ')}`);
    console.log('🎉 ALL V13 RANKED MODE E2E CHECKS PASSED WITH ZERO ERRORS!');
  } finally {
    await browser?.close();
    srv.kill('SIGTERM');
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

run().catch((err) => {
  console.error('❌ E2E FAILED:', err);
  process.exit(1);
});
