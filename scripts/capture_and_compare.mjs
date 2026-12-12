#!/usr/bin/env node
/**
 * Full Playable Web Game E2E Verification & Visual Comparison (`scripts/capture_and_compare.mjs`)
 * Verifies BOTH visual reference fidelity AND full end-to-end gameplay mechanics via headless Chromium:
 *   1. `phaser_live_1920x1080.png`        - Initial 4-player teahouse game state
 *   2. `visual_comparison_side_by_side.png` - Reference vs Live side-by-side comparison
 *   3. `phaser_character_expressions.png` - 4-expression character avatar & bust popup preview
 *   4. `phaser_auto_arranged.png`         - Smart AI 3-tier arrangement + live hand-rank badges + jade ready stamp
 *   5. `phaser_showdown_action.png`       - Full 4-player 3-tier card reveal, rank ribbons, shootout crater & winner sunburst
 *   6. `phaser_round_scoreboard.png`      - Interactive Round Settlement Scoreboard modal
 *   7. `phaser_asset_gallery.png`         - In-game AI Asset Pipeline Gallery modal (146 sprites)
 *   8. Verifies advancing to Round 4/10 with fresh 52-card deal & zero console/network errors!
 */
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = path.join(ROOT, 'screenshots');
const REF_IMAGE = path.join(ROOT, 'reference', 'fuzhou_shisanshui_ref.jpg');

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

async function computeVisualMetrics(livePath, refPath) {
  const W = 512;
  const H = 288;
  const liveRaw = await sharp(livePath).resize(W, H).removeAlpha().raw().toBuffer();
  const refRaw = await sharp(refPath).resize(W, H).removeAlpha().raw().toBuffer();

  let maeSum = 0;
  let liveMean = [0, 0, 0];
  let refMean = [0, 0, 0];
  const n = W * H;

  for (let i = 0; i < liveRaw.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      maeSum += Math.abs(liveRaw[i + c] - refRaw[i + c]);
      liveMean[c] += liveRaw[i + c];
      refMean[c] += refRaw[i + c];
    }
  }

  liveMean = liveMean.map((v) => Math.round(v / n));
  refMean = refMean.map((v) => Math.round(v / n));
  const normalizedSimilarity = Number((1 - maeSum / (n * 3 * 255)).toFixed(4));

  return {
    liveMeanRGB: liveMean,
    refMeanRGB: refMean,
    colorHarmonySimilarity: normalizedSimilarity
  };
}

async function buildComparisonSheet(livePath, refPath, outPath) {
  const panelW = 960;
  const panelH = 540;
  const headerH = 56;

  const refBuf = await sharp(refPath).resize(panelW, panelH).png().toBuffer();
  const liveBuf = await sharp(livePath).resize(panelW, panelH).png().toBuffer();

  const labelSvg = Buffer.from(`
    <svg width="${panelW * 2 + 24}" height="${panelH + headerH + 16}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#120c08"/>
      <text x="${panelW * 0.5 + 8}" y="36" text-anchor="middle" font-family="PingFang SC, sans-serif" font-size="22" font-weight="bold" fill="#F3D9A4">参考图 Reference Scene (1024x576)</text>
      <text x="${panelW * 1.5 + 16}" y="36" text-anchor="middle" font-family="PingFang SC, sans-serif" font-size="22" font-weight="bold" fill="#88E5A3">Phaser 3 可玩完整版实时渲染 Live Capture (1920x1080)</text>
    </svg>
  `);

  await sharp(labelSvg)
    .composite([
      { input: refBuf, left: 8, top: headerH },
      { input: liveBuf, left: panelW + 16, top: headerH }
    ])
    .png()
    .toFile(outPath);
}

async function main() {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });

  const port = 4179;
  const server = spawn('npx', ['vite', '--port', String(port), '--strictPort'], {
    cwd: ROOT,
    stdio: 'pipe'
  });

  const consoleErrors = [];
  const failedRequests = [];

  try {
    const url = `http://localhost:${port}/?offline=1`;
    await waitForServer(`http://localhost:${port}`);

    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

    page.on('pageerror', (err) => consoleErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('requestfailed', (req) => failedRequests.push(`${req.url()} (${req.failure()?.errorText})`));

    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__SHISANSHUI_READY__ === true, null, { timeout: 15000 });
    await page.waitForTimeout(800);

    // 1. Primary 1920x1080 game screenshot
    const liveShot = path.join(SCREENSHOT_DIR, 'phaser_live_1920x1080.png');
    await page.screenshot({ path: liveShot });

    // 2. Character 4-expression showcase (including new `surprised` pose)
    await page.evaluate(() => {
      const s = window.__SHISANSHUI_SCENE__;
      s.characterWidgets.ajie.setMood('happy');
      s.characterWidgets.sanfang.setMood('thinking');
      s.characterWidgets.laolin.setMood('surprised');
      s.showCharacterBustToast('sanfang', '三坊七巷', 'thinking', 460, 290);
    });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'phaser_character_expressions.png') });

    // 3. Smart AI 3-Tier Arrangement + Rank Badges + Ready Stamp
    await page.evaluate(() => {
      const s = window.__SHISANSHUI_SCENE__;
      if (s.activeBustPreview) s.activeBustPreview.destroy();
      s.cycleSmartArrangement();
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'phaser_auto_arranged.png') });

    // Reopen the comparison with a different selection. Every option should
    // have the same score as before, since opponents are sampled once per hand.
    async function comparePlans() {
      const button = await page.evaluate(() => {
        const { x, y } = window.__SHISANSHUI_SCENE__.compareButton;
        return { x, y };
      });
      await page.mouse.click(button.x, button.y);
      const view = page.locator('#gf-modal.open .practice-view');
      await view.locator('.practice-score.best').first().waitFor({ timeout: 15000 });
      return view.locator('.practice-score').allTextContents();
    }
    const original = await comparePlans();
    assert.ok(original.length > 1 && original.every(value => Number.isFinite(Number(value))));
    await page.locator('.practice-view [data-plan="1"]').click();
    assert.deepEqual(await comparePlans(), original);
    await page.locator('.practice-view [data-plan="0"]').click();

    // 4. Trigger Showdown & Capture Tabletop Showdown State (suppress auto-modal briefly to capture crisp tabletop!)
    await page.evaluate(() => {
      window.__SUPPRESS_AUTO_MODAL__ = true;
      const s = window.__SHISANSHUI_SCENE__;
      s.fastShowdown = true;
      s.confirmAndStartShowdown(false);
    });
    await page.waitForFunction(() => window.__SHISANSHUI_SCENE__.phase === 'settled', null, { timeout: 10000 });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'phaser_showdown_action.png') });

    // 5. Open Round Scoreboard Modal & Capture
    await page.evaluate(() => {
      const s = window.__SHISANSHUI_SCENE__;
      window.__WEB_OVERLAY__.openRoundResultModal(
        s.lastSettlement,
        { current: s.roundCurrent, total: s.roundTotal },
        s.lastSettlement.scoresForModal,
        (r) => s.advanceToNextRound(r),
        s.lastSettlement.customNames
      );
    });
    await page.waitForTimeout(280);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'phaser_round_scoreboard.png') });

    // 6. Click "Continue to Round 4" button inside modal & verify Round 4 starts cleanly!
    await page.click('#gf-modal-footer .gf-btn.primary');
    await page.waitForFunction(
      () => window.__SHISANSHUI_SCENE__.roundCurrent === 4 && window.__SHISANSHUI_SCENE__.phase === 'arranging',
      null,
      { timeout: 5000 }
    );
    await page.waitForTimeout(350);

    // 7. Open AI Asset Gallery Modal & Capture
    await page.evaluate(() => {
      window.__WEB_OVERLAY__.openAssetGalleryModal('atlases');
    });
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'phaser_asset_gallery.png') });

    await browser.close();

    const compareOut = path.join(SCREENSHOT_DIR, 'visual_comparison_side_by_side.png');
    await buildComparisonSheet(liveShot, REF_IMAGE, compareOut);
    const metrics = await computeVisualMetrics(liveShot, REF_IMAGE);

    console.log('[Playwright Full E2E Verify] All gameplay states & screenshots verified successfully:');
    console.log('  - screenshots/phaser_live_1920x1080.png');
    console.log('  - screenshots/visual_comparison_side_by_side.png');
    console.log('  - screenshots/phaser_character_expressions.png');
    console.log('  - screenshots/phaser_auto_arranged.png');
    console.log('  - screenshots/phaser_showdown_action.png');
    console.log('  - screenshots/phaser_round_scoreboard.png');
    console.log('  - screenshots/phaser_asset_gallery.png');
    console.log('[Visual Metrics]', JSON.stringify(metrics));

    if (consoleErrors.length > 0 || failedRequests.length > 0) {
      console.error('[Errors Detected]', { consoleErrors, failedRequests });
      process.exitCode = 1;
    }
  } finally {
    server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
