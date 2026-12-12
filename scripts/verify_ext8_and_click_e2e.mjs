#!/usr/bin/env node
/**
 * Comprehensive Unit + Playwright E2E Verification (`scripts/verify_ext8_and_click_e2e.mjs`) for:
 *   1. Hand Card Tap-to-Select + Click-Slot Placement (`手牌原有的点选方式也要支持`) coexisting with Drag-and-Drop
 *   2. Straight Ranking (`10JQKA > A2345 > 9TJQK > 89TJQ > ... > 34567 > 23456`; `A2345 > 23456`)
 *   3. 4~8 Player Extended Mode (`ext8`) Full Rule Suite:
 *      - Deck sizes: 4p=52, 5p=65 (+♦), 6p=78, 7p=91, 8p=104; duplicate suit counts as original suit for flushes
 *      - 5-card hierarchy: 五同 > 同花顺 > 四条 > 葫芦 > 同花 > 顺子 > 三条 > 两对 > 一对 > 高牌
 *      - 3-card Head hierarchy: 三条 > 一对 > 高牌
 *      - For 三顺 in an extended room with up to four players, QKA and A23 both qualify.
 *      - 五同 water: +10 water in Mid AND +10 water in Tail (Mid does NOT double)
 *      - 五人及以上仅六对半可报到，其余玩家继续逐墩结算。
 *   4. Live 8-Player Room Creation, 8-Seat Waiting Grid, 104-Card Deal, 8-Seat Table & Showdown Settlement!
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {
  HAND_CATEGORY,
  createShuffledDeck,
  isSeq3,
  evaluateTier,
  compareTierEvals,
  getTierWaterValue,
  detectSpecialHand,
  settleFourPlayerRound
} from '../src/engine/ShisanshuiEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = path.join(ROOT, 'screenshots');

const RANK_NAME = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
  10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A'
};

let seqId = 1;
function mk(suit, val) {
  return { id: `u_${seqId++}_${suit}_${val}`, suit, rank: RANK_NAME[val], val };
}

function runExtendedEngineUnitTests() {
  console.log('--- Running Exhaustive Unit Tests for A2345 Straights & 4~8p Extended Mode ---');

  // 1. Deck Scaling: 4p=52, 5p=65 (+♦), 6p=78, 7p=91, 8p=104
  assert.equal(createShuffledDeck(4, 'ext8').length, 52);
  const deck5 = createShuffledDeck(5, 'ext8');
  assert.equal(deck5.length, 65, '5 players must use 65 cards');
  assert.equal(deck5.filter((c) => c.suit === 'diamond').length, 26, '5p adds 13 duplicate diamond cards (A~K)');
  assert.equal(createShuffledDeck(6, 'ext8').length, 78);
  assert.equal(createShuffledDeck(7, 'ext8').length, 91);
  assert.equal(createShuffledDeck(8, 'ext8').length, 104);

  // Duplicate suit counts as original suit in flush, and enables Five-of-a-Kind!
  const dupFlush = [mk('diamond', 14), mk('diamond', 14), mk('diamond', 11), mk('diamond', 8), mk('diamond', 3)];
  assert.equal(evaluateTier(dupFlush, 'ext8').category, HAND_CATEGORY.FLUSH, 'Duplicate suit cards still count as flush');

  const fiveAces = [mk('spade', 14), mk('heart', 14), mk('club', 14), mk('diamond', 14), mk('diamond', 14)];
  const fiveEv = evaluateTier(fiveAces, 'ext8');
  assert.equal(fiveEv.category, HAND_CATEGORY.FIVE_OF_A_KIND);
  assert.equal(getTierWaterValue('mid', fiveEv), 10, 'Mid 五同 wins 10 water (does NOT double)');
  assert.equal(getTierWaterValue('tail', fiveEv), 10, 'Tail 五同 wins 10 water');

  // 2. Exact 10-Straight Ranking Order (BOTH classic4 & ext8):
  // 10JQKA > A2345 > 9TJQK > 89TJQ > 789TJ > 6789T > 56789 > 45678 > 34567 > 23456
  const orderedStraights = [
    [10, 11, 12, 13, 14], // 10JQKA (#1)
    [14, 2, 3, 4, 5],     // A2345  (#2!)
    [9, 10, 11, 12, 13],  // 9TJQK  (#3)
    [8, 9, 10, 11, 12],   // 89TJQ
    [7, 8, 9, 10, 11],    // 789TJ
    [6, 7, 8, 9, 10],     // 6789T
    [5, 6, 7, 8, 9],      // 56789
    [4, 5, 6, 7, 8],      // 45678
    [3, 4, 5, 6, 7],      // 34567
    [2, 3, 4, 5, 6]       // 23456  (#10)
  ];
  const suitsCycle = ['spade', 'heart', 'club', 'diamond', 'spade'];
  for (const mode of ['classic4', 'ext8']) {
    const evals = orderedStraights.map((vals) =>
      evaluateTier(vals.map((v, idx) => mk(suitsCycle[idx], v)), mode)
    );
    for (let i = 0; i < evals.length - 1; i++) {
      assert.equal(
        compareTierEvals(evals[i], evals[i + 1]),
        1,
        `[${mode}] Expected straight #${i} > straight #${i + 1}`
      );
    }
    // Explicitly assert A2345 > 23456!
    assert.equal(compareTierEvals(evals[1], evals[9]), 1, `[${mode}] A2345 MUST beat 23456!`);
  }

  // 3. 三顺 detection is independent of ordinary head ranking.
  const hTrips = evaluateTier([mk('spade', 3), mk('heart', 3), mk('club', 3)], 'ext8');
  const hFlush = evaluateTier([mk('spade', 9), mk('spade', 6), mk('spade', 2)], 'ext8');
  const hQKA = evaluateTier([mk('spade', 12), mk('heart', 13), mk('club', 14)], 'ext8');
  const hJQK = evaluateTier([mk('spade', 11), mk('heart', 12), mk('club', 13)], 'ext8');
  const h234 = evaluateTier([mk('spade', 2), mk('heart', 3), mk('club', 4)], 'ext8');
  const hPair = evaluateTier([mk('spade', 14), mk('heart', 14), mk('club', 9)], 'ext8');
  const hA23 = evaluateTier([mk('spade', 14), mk('heart', 2), mk('club', 3)], 'ext8');
  const hKA2 = evaluateTier([mk('spade', 13), mk('heart', 14), mk('club', 2)], 'ext8'); // KA2 is NOT straight in ext8 -> 高牌!

  assert.equal(isSeq3([12, 13, 14], 'ext8'), true, 'QKA is a valid 3-card straight in ext8');
  assert.equal(isSeq3([2, 3, 14], 'ext8'), true, 'A23 qualifies for 三顺 in ext8');
  assert.equal(isSeq3([2, 13, 14], 'ext8'), false, 'KA2 is NOT a 3-card straight in ext8');
  assert.equal(hA23.category, HAND_CATEGORY.WULONG);
  assert.equal(hKA2.category, HAND_CATEGORY.WULONG);

  assert.equal(hFlush.category, HAND_CATEGORY.WULONG);
  assert.equal(hQKA.category, HAND_CATEGORY.WULONG);
  assert.equal(compareTierEvals(hTrips, hPair), 1, 'Head 三条 > 一对');
  assert.equal(compareTierEvals(hFlush, hQKA), -1, 'Head 962 < QKA');
  assert.equal(compareTierEvals(hQKA, hJQK), 1, 'Head QKA > JQK');
  assert.equal(compareTierEvals(hJQK, h234), 1, 'Head JQK > 234');
  assert.equal(compareTierEvals(h234, hPair), -1, 'Head 234 < AA9');
  assert.equal(compareTierEvals(hPair, hKA2), 1, 'Head 一对 > 高牌(KA2)');

  // 4. `ext8` 报到 Rules: ONLY 三顺 > 六对半; 三花 is NOT 报到!
  const sanhua13 = [
    mk('spade', 2), mk('spade', 5), mk('spade', 9),
    mk('heart', 2), mk('heart', 4), mk('heart', 7), mk('heart', 10), mk('heart', 13),
    mk('club', 3), mk('club', 6), mk('club', 8), mk('club', 11), mk('club', 14)
  ];
  assert.equal(detectSpecialHand(sanhua13, 'ext8'), null, '三花 must NOT trigger 报到 in ext8!');

  const sanshunQKA = [
    mk('spade', 12), mk('heart', 13), mk('club', 14), // QKA valid head straight in ext8!
    mk('spade', 2), mk('heart', 3), mk('club', 4), mk('diamond', 5), mk('spade', 6),
    mk('heart', 6), mk('club', 7), mk('diamond', 8), mk('spade', 9), mk('heart', 10)
  ];
  const spSanshun = detectSpecialHand(sanshunQKA, 'ext8');
  assert.equal(spSanshun?.key, 'sanshunzi', 'QKA + two 5-card straights must qualify as 报到·三顺 in ext8!');

  const sanshunA23 = [
    mk('spade', 14), mk('heart', 2), mk('club', 3),
    mk('spade', 5), mk('heart', 6), mk('club', 7), mk('diamond', 8), mk('spade', 9),
    mk('heart', 9), mk('club', 10), mk('diamond', 11), mk('spade', 12), mk('heart', 13)
  ];
  assert.equal(detectSpecialHand(sanshunA23, 'ext8', 4)?.key, 'sanshunzi');
  assert.equal(detectSpecialHand(sanshunA23, 'ext8', 5), null);

  const liuduiban13 = [
    mk('spade', 9), mk('heart', 9), mk('club', 9), mk('diamond', 9), // quad = 2 pairs
    mk('spade', 7), mk('heart', 7), mk('club', 7),                   // trips = 1 pair + 1 single
    mk('spade', 2), mk('diamond', 2),
    mk('club', 5), mk('heart', 5),
    mk('spade', 12), mk('diamond', 12)
  ];
  const spLiuduiban = detectSpecialHand(liuduiban13, 'ext8');
  assert.equal(spLiuduiban?.key, 'liuduiban');

  // 5. Players who did not declare still settle normally against each other.
  const ordinaryWithWutong = {
    head: [mk('spade', 4), mk('heart', 4), mk('club', 4)],
    mid: [mk('spade', 13), mk('heart', 13), mk('club', 13), mk('diamond', 13), mk('diamond', 13)], // 五同 K!
    tail: [mk('spade', 14), mk('heart', 14), mk('club', 14), mk('diamond', 14), mk('diamond', 14)], // 五同 A!
    useSpecial: false
  };
  const ordinaryWeak = {
    head: [mk('spade', 2), mk('heart', 5), mk('club', 8)],
    mid: [mk('spade', 3), mk('heart', 3), mk('club', 6), mk('diamond', 9), mk('spade', 11)],
    tail: [mk('spade', 10), mk('heart', 10), mk('club', 7), mk('diamond', 7), mk('spade', 12)],
    useSpecial: false
  };

  const sweepRes = settleFourPlayerRound(
    {
      P_Sanshun: { ...spSanshun.partition, special: spSanshun, useSpecial: true },
      P_Liuduiban: { ...spLiuduiban.partition, special: spLiuduiban, useSpecial: true },
      P_Wutong: ordinaryWithWutong,
      P_Weak: ordinaryWeak
    },
    1000,
    'ext8'
  );
  assert.equal(sweepRes.anyBaodaoDeclared, true);
  assert.equal(sweepRes.anyBaodaoSweep, false);
  assert.equal(sweepRes.results.P_Sanshun.netWater, 9, '三顺 wins +3 from 六对半 and +3 from each ordinary => +9');
  assert.equal(sweepRes.results.P_Liuduiban.netWater, 3, '六对半 loses -3 to 三顺 and wins +3 from each ordinary => +3');
  const shot = (3 + 10 + 10) * 2;
  assert.equal(sweepRes.results.P_Wutong.netWater, shot - 6);
  assert.equal(sweepRes.results.P_Weak.netWater, -shot - 6);

  console.log('[Unit Tests Passed] Straight order, deck scaling, head order, 五同 and 报到 settlement verified!');
}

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

async function clickCanvasPoint(page, gameX, gameY) {
  const pt = await page.evaluate(
    ({ gx, gy }) => {
      const rect = document.querySelector('#game-container canvas').getBoundingClientRect();
      return {
        x: rect.left + (gx / 1920) * rect.width,
        y: rect.top + (gy / 1080) * rect.height
      };
    },
    { gx: gameX, gy: gameY }
  );
  await page.mouse.click(pt.x, pt.y);
}

async function dragOnCanvas(page, fromGameX, fromGameY, toGameX, toGameY) {
  const pts = await page.evaluate(
    ({ gx1, gy1, gx2, gy2 }) => {
      const rect = document.querySelector('#game-container canvas').getBoundingClientRect();
      return {
        x1: rect.left + (gx1 / 1920) * rect.width,
        y1: rect.top + (gy1 / 1080) * rect.height,
        x2: rect.left + (gx2 / 1920) * rect.width,
        y2: rect.top + (gy2 / 1080) * rect.height
      };
    },
    { gx1: fromGameX, gy1: fromGameY, gx2: toGameX, gy2: toGameY }
  );
  await page.mouse.move(pts.x1, pts.y1);
  await page.mouse.down();
  await page.mouse.move((pts.x1 + pts.x2) * 0.5, (pts.y1 + pts.y2) * 0.5, { steps: 6 });
  await page.mouse.move(pts.x2, pts.y2, { steps: 6 });
  await page.mouse.up();
}

async function main() {
  runExtendedEngineUnitTests();
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });

  const port = 3120;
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
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    for (const [label, p] of [['HostA', pageA], ['GuestB', pageB]]) {
      p.on('pageerror', (e) => errors.push(`[${label} pageerror] ${e.message}`));
      p.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`[${label} console.error] ${msg.text()}`);
      });
    }

    await pageA.goto(baseUrl, { waitUntil: 'networkidle' });
    await pageA.click('#auth-guest-btn');
    await pageA.waitForSelector('#lobby-screen.active');

    await pageB.goto(baseUrl, { waitUntil: 'networkidle' });
    await pageB.click('#auth-guest-btn');
    await pageB.waitForSelector('#lobby-screen.active');

    // 1. Host A creates an 8-Player Extended Room (`ext8`)!
    await pageA.click('#lobby-create-modal-btn');
    await pageA.waitForSelector('#cr-mode');
    await pageA.selectOption('#cr-mode', 'ext8');
    await pageA.selectOption('#cr-auto-arrange', 'enabled');
    await pageA.fill('#cr-name', '八人加色五同大乱斗');
    await pageA.click('#gf-modal-footer .gf-btn.primary');
    await pageA.waitForSelector('#room-waiting-panel.visible');

    const roomCode = (await pageA.textContent('#wait-room-sub')).match(/(\d{6})/)[1];

    // Guest B joins, then Host A clicks `⚡ 补满8人AI`!
    await pageB.fill('#join-room-code-input', roomCode);
    await pageB.click('#join-by-code-form button[type="submit"]');
    await pageB.waitForSelector('#room-waiting-panel.visible');

    await pageA.click('#wait-fill-bots-btn');
    await pageA.waitForFunction(
      () => window.__AUTH_LOBBY_UI__?.currentRoom?.seats.filter(Boolean).length === 8
    );
    await pageB.click('#wait-ready-btn');
    await pageA.waitForFunction(() => document.querySelector('#wait-start-btn')?.disabled === false);
    await pageA.screenshot({ path: path.join(SCREENSHOT_DIR, 'ext8_01_waiting_8seats.png') });

    // Start the full 8-Player Game (104 cards)!
    await pageA.click('#wait-start-btn');
    await Promise.all([
      pageA.waitForFunction(() => window.__SHISANSHUI_SCENE__?.phase === 'arranging' && window.__SHISANSHUI_SCENE__?.handCards.length === 13),
      pageB.waitForFunction(() => window.__SHISANSHUI_SCENE__?.phase === 'arranging' && window.__SHISANSHUI_SCENE__?.handCards.length === 13)
    ]);
    await pageA.waitForTimeout(300);

    const tableState8 = await pageA.evaluate(() => ({
      gameMode: window.__SHISANSHUI_SCENE__.gameMode,
      maxPlayers: window.__SHISANSHUI_SCENE__.maxPlayers,
      activePosLen: window.__SHISANSHUI_SCENE__.activePosKeys.length,
      oppDeckCount: Object.keys(window.__SHISANSHUI_SCENE__.opponentDeckContainers).length,
      anyPreSelected: window.__SHISANSHUI_SCENE__.handCards.some((c) => c.data.selected)
    }));
    assert.equal(tableState8.gameMode, 'ext8');
    assert.equal(tableState8.maxPlayers, 8);
    assert.equal(tableState8.activePosLen, 8, 'All 8 positions must be active!');
    assert.equal(tableState8.oppDeckCount, 7, 'All 7 opponent card-back fans must render cleanly!');
    assert.equal(tableState8.anyPreSelected, false, 'All 13 hand cards start unselected for clean tap-to-select!');

    // =========================================================================
    // TEST TAP-TO-SELECT + CLICK-SLOT PLACEMENT + DRAG COEXISTENCE!
    // =========================================================================
    const pts0 = await pageA.evaluate(() => {
      const s = window.__SHISANSHUI_SCENE__;
      return {
        c0: { id: s.handCards[0].data.id, x: s.handCards[0].sprite.x, y: s.handCards[0].sprite.y },
        c1: { id: s.handCards[1].data.id, x: s.handCards[1].sprite.x, y: s.handCards[1].sprite.y },
        c2: { id: s.handCards[2].data.id, x: s.handCards[2].sprite.x, y: s.handCards[2].sprite.y },
        head0: { x: s.tierSlots.head[0].x, y: s.tierSlots.head[0].y },
        mid0: { x: s.tierSlots.mid[0].x, y: s.tierSlots.mid[0].y },
        tail0: { x: s.tierSlots.tail[0].x, y: s.tierSlots.tail[0].y }
      };
    });

    // Click hand cards 0, 1, 2 to select all 3 via real mouse clicks!
    await clickCanvasPoint(pageA, pts0.c0.x, pts0.c0.y);
    await clickCanvasPoint(pageA, pts0.c1.x, pts0.c1.y);
    await clickCanvasPoint(pageA, pts0.c2.x, pts0.c2.y);

    const selectedCount = await pageA.evaluate(() =>
      window.__SHISANSHUI_SCENE__.currentHandData.filter((c) => c.selected).length
    );
    assert.equal(selectedCount, 3, 'Clicking 3 hand cards must select all 3!');
    await pageA.screenshot({ path: path.join(SCREENSHOT_DIR, 'ext8_02_8player_table_tap_select.png') });

    // Click Head slot 0 -> places all 3 selected cards into Head tier!
    await clickCanvasPoint(pageA, pts0.head0.x, pts0.head0.y);
    const headCountAfterClick = await pageA.evaluate(() =>
      window.__SHISANSHUI_SCENE__.tierSlots.head.filter((s) => s.card).length
    );
    assert.equal(headCountAfterClick, 3, 'Clicking empty Head slot with 3 selected cards must place all 3 into Head!');

    // Click 1 hand card -> click Mid slot 0 -> places 1 card into Mid[0]!
    const nextCardPt = await pageA.evaluate(() => {
      const c = window.__SHISANSHUI_SCENE__.handCards[0];
      return { id: c.data.id, x: c.sprite.x, y: c.sprite.y };
    });
    await clickCanvasPoint(pageA, nextCardPt.x, nextCardPt.y);
    await clickCanvasPoint(pageA, pts0.mid0.x, pts0.mid0.y);
    const mid0Id = await pageA.evaluate(() => window.__SHISANSHUI_SCENE__.tierSlots.mid[0].card?.id);
    assert.equal(mid0Id, nextCardPt.id, 'Single tap-select + click slot must place that exact card!');

    // Also drag another hand card into Tail[0] to confirm drag still works alongside tap-select!
    const dragCardPt = await pageA.evaluate(() => {
      const c = window.__SHISANSHUI_SCENE__.handCards[0];
      return { id: c.data.id, x: c.sprite.x, y: c.sprite.y };
    });
    await dragOnCanvas(pageA, dragCardPt.x, dragCardPt.y, pts0.tail0.x, pts0.tail0.y);
    const tail0Id = await pageA.evaluate(() => window.__SHISANSHUI_SCENE__.tierSlots.tail[0].card?.id);
    assert.equal(tail0Id, dragCardPt.id, 'Dragging hand card into Tail[0] must work alongside tap-select!');
    console.log('[Tap-Select + Drag] Verified: Multi-tap select, single-tap select + slot click, and drag-and-drop all work seamlessly!');

    // Auto-arrange & submit on Host A and Guest B -> watch full 8-Player Showdown & Settlement!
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

    await Promise.all([
      pageA.waitForSelector('#gf-modal.open', { timeout: 15000 }),
      pageB.waitForSelector('#gf-modal.open', { timeout: 15000 })
    ]);
    await pageA.screenshot({ path: path.join(SCREENSHOT_DIR, 'ext8_03_8player_settlement.png') });

    const settle8Check = await pageA.evaluate(() => {
      const res = window.__SHISANSHUI_SCENE__.lastSettlement.results;
      const keys = Object.keys(res);
      const waterSum = keys.reduce((acc, k) => acc + res[k].netWater, 0);
      return { playerRows: keys.length, waterSum };
    });
    assert.equal(settle8Check.playerRows, 8, '8-player settlement must contain all 8 players!');
    assert.equal(settle8Check.waterSum, 0, '8-player settlement net water must sum strictly to 0!');
    console.log('[8-Player Extended Mode] Verified: Full 8-player 104-card round dealt, played, and zero-sum settled!');

    await browser.close();

    if (errors.length > 0) {
      console.error('[Ext8 E2E Errors]', errors);
      process.exitCode = 1;
    } else {
      console.log('[Ext8 E2E Complete] ALL Tap-Select + A2345 Straights + 4~8p Extended Mode checks passed with ZERO errors!');
    }
  } finally {
    serverProc.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('[Ext8 E2E Fatal]', err);
  process.exit(1);
});
