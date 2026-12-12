import { SUIT_SYMBOL } from '../engine/ShisanshuiEngine.js';
import {
  ACHIEVEMENT_CATEGORIES,
  ACHIEVEMENT_MAP,
  EXCLUSIVE_TITLES,
  RANK_TITLES,
  RARITY_META,
  ensureUserAchievementState,
  applyRoundMetricsToStats,
  buildAchievementViewData,
  getActiveCurseTitle,
  getUnclaimedAchievementCount
} from '../engine/Achievements.js';
import {
  RANK_MAJOR_SUMMARY,
  RANK_SEASON_NAME,
  INITIAL_RANK_RP,
  getRankInfoByRp
} from '../engine/RankSystem.js';
import { wsClient } from '../net/WsClient.js';
import { soundFX } from '../audio/SoundManager.js';

const OFFLINE_ACH_KEY = 'shisanshui_offline_achievements_v1';
const OFFLINE_FEEDBACK_KEY = 'shisanshui_offline_feedback_v1';

const FEEDBACK_CATS = [
  { id: 'bug', label: '🐛 Bug 反馈' },
  { id: 'feature', label: '💡 功能建议' },
  { id: 'rules', label: '⚖️ 规则探讨' },
  { id: 'ui', label: '🎨 界面/手感' },
  { id: 'other', label: '💬 其他吐槽' }
];

/**
 * Web Modal & Asset Gallery Controller (`src/ui/WebOverlay.js`)
 * Provides rich HTML/CSS Guofeng dialogs over the Phaser 3 canvas:
 *   1. Authentic Fuzhou Shisanshui Rules & Scoring Reference
 *   2. Controls & Keyboard Shortcuts Help Dialog
 *   3. Game Settings (Sound Mute, Card Back Skin: Royal Blue vs Crimson Gold, Animation Speed, Tournament Reset)
 *   4. Round Showdown Scoreboard & 10-Round Standings Modal
 *   5. Interactive AI Asset Pipeline Gallery (inspects standalone WebP layers, 4x4 character sheets, and packed atlases!)
 */
export class WebOverlay {
  constructor(getScene) {
    this.getScene = getScene;
    this.backdrop = document.getElementById('gf-modal');
    this.titleEl = document.getElementById('gf-modal-title');
    this.bodyEl = document.getElementById('gf-modal-body');
    this.footerEl = document.getElementById('gf-modal-footer');
    this.closeBtn = document.getElementById('gf-modal-close');
    this.rankPromoEl = document.getElementById('rank-promo-overlay');
    this.rankPromoTimer = null;

    this.closeBtn.addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.rankPromoEl?.classList.contains('open')) {
          this.closeRankChangeAnimation();
        } else if (this.isOpen()) {
          this.close();
        }
      }
    });
  }

  isOpen() {
    return this.backdrop.classList.contains('open');
  }

  open({ title, bodyHtml, footerButtons = [] }) {
    this.titleEl.innerHTML = title;
    this.bodyEl.innerHTML = bodyHtml;
    this.footerEl.innerHTML = '';

    footerButtons.forEach((btn) => {
      const el = document.createElement('button');
      el.className = `gf-btn ${btn.primary ? 'primary' : ''}`;
      el.textContent = btn.label;
      el.addEventListener('click', () => {
        soundFX.playCardClick();
        btn.onClick?.();
      });
      this.footerEl.appendChild(el);
    });

    this.backdrop.classList.add('open');
    if (this.bodyEl) this.bodyEl.scrollTop = 0;
    window.__MOBILE_ADAPTER__?.refreshLayout();
  }

  close() {
    this.backdrop.classList.remove('open');
  }

  openRulesModal() {
    this.open({
      title: '📜 福建十三水 · 经典四人场 & 4～8人扩展场完整规则手册',
      bodyHtml: `
        <p style="margin-bottom:10px;">游戏提供 <strong>🏮 经典四人场（2～4人，52张）</strong> 与 <strong>🔥 4～8人扩展场（最多8人，每超4人额外加入1组13张重复花色副本：5人65张、6人78张、7人91张、8人104张）</strong> 两种模式。每人发 13 张牌分成三墩：<strong>头墩 3 张 ≤ 中墩 5 张 ≤ 尾墩 5 张</strong>。</p>
        <div class="rule-grid">
          <div class="rule-box">
            <h4>一、牌型大小与五同、同花比较</h4>
            <p style="font-size:13px;line-height:1.58;">
              • <strong>五张牌型</strong>：<strong>五同 &gt; 同花顺 &gt; 四条 &gt; 葫芦 &gt; 同花 &gt; 顺子 &gt; 三条 &gt; 两对 &gt; 一对 &gt; 高牌</strong><br/>
              • <strong>任何场次头墩三张</strong>：<strong>没有同花和顺子</strong>，严格按 <strong>三条 &gt; 一对 &gt; 乌龙/高牌</strong> 比较！<br/>
              • <strong>同花内部比较（5人及以上加色场）</strong>：同花中 <strong>三条 &gt; 两对 &gt; 一对 &gt; 单张</strong>。<br/>
              • <strong>五同加成</strong>：5人及以上启用五同（中/尾墩），<strong>所在墩对每家赢 10 水（中墩不翻倍）</strong>！
            </p>
          </div>
          <div class="rule-box">
            <h4>二、顺子大小铁律（A最大）</h4>
            <p style="font-size:13px;line-height:1.58;">
              • <strong>A=14 为最大点</strong>，五张顺子从大到小逐位比较：<br/>
              &nbsp;&nbsp;<code>10JQKA &gt; A2345 &gt; 9TJQK &gt; … &gt; 34567 &gt; 23456</code><br/>
              &nbsp;&nbsp;（<strong>10JQKA 最大，A2345 为第二大顺子，大于 23456！</strong>）
            </p>
          </div>
          <div class="rule-box">
            <h4>三、「报到」规则与继续比牌</h4>
            <p style="font-size:13px;line-height:1.58;">
              • <strong>经典4人场报到</strong>：<code>三花 &gt; 三顺 &gt; 六对半</code>；<strong>5人及以上场报到</strong>：<strong>没有同花报到和顺子报到，仅保留「六对半」</strong>（4人扩展房支持 <code>三顺 &gt; 六对半</code>）。<br/>
              • <strong>不强制结算</strong>：有人报到时<strong>不会直接强制结束牌局</strong>，其余未报到玩家继续正常摆牌，并在开牌时正常逐墩比牌与计分！
            </p>
          </div>
          <div class="rule-box">
            <h4>四、倒水打枪、投降与全垒打翻倍</h4>
            <p style="font-size:13px;line-height:1.58;">
              • <strong>⚠️ 倒水与打枪（2倍）</strong>：不限制倒水摆放；一旦倒水按被未倒水玩家打枪（2倍）结算。全垒打在打枪（×2）基础上再 ×2，总计 <strong>×4</strong>。<br/>
              • <strong>🏳️ 投降与全垒打联动</strong>：每局最多允许 1 人投降（默认向各家认输 <strong>3 水</strong>）；<strong>投降不阻断全垒打</strong>：房间总人数 ≥ 4 人且某玩家对其余所有参与常规比牌的对手（至少 2 家）全部打枪时，触发全垒打，此时<strong>投降玩家向在场其余每家的赔付再翻倍为每家 6 水</strong>！
            </p>
          </div>
        </div>
      `,
      footerButtons: [{ label: '明白了，返回牌桌', primary: true, onClick: () => this.close() }]
    });
  }

  openHelpModal() {
    this.open({
      title: '💡 操作指南与快捷技巧',
      bodyHtml: `
        <div class="rule-grid">
          <div class="rule-box">
            <h4>🖱️ 鼠标 / 触屏摆牌</h4>
            <p>
              • <strong>选牌入槽</strong>：点击底部手牌选中（或直接拖拽卡牌），再点击桌面头/中/尾墩空框即可放入。<br/>
              • <strong>退回/互换</strong>：点击已放入墩槽内的扑克牌，可将其一键退回手牌区重新调整。<br/>
              • <strong>角色互动</strong>：点击牌桌任意一位玩家的圆形头像，可切换 4 套一致表情并欣赏高清半身立绘！
            </p>
          </div>
          <div class="rule-box">
            <h4>⚡ 智能推荐理牌</h4>
            <p>
              • 连续点击<strong>「自动理牌」</strong>切换综合、冲头、强底等可选方案。<br/>
              • 单机练习中，摆满三墩后点<strong>「摆法对比」</strong>，用相同的模拟对手比较场均净水。切换推荐后可在这里恢复上一次完整的手摆方案。<br/>
              • 点击 <strong>「☰ 牌型排序」</strong> 可按点数或花色整理手牌。
            </p>
          </div>
          <div class="rule-box">
            <h4>⌨️ 键盘快捷键</h4>
            <p>
              • <code>Space</code>：智能自动理牌 / 切换下一套推荐方案<br/>
              • <code>Enter</code>：确认摆牌并开始比牌开奖<br/>
              • <code>R</code>：清空三墩重新摆牌<br/>
              • <code>N</code>：比牌结束后快速开始下一局<br/>
              • <code>G</code>：打开 AI 美术资源画廊
            </p>
          </div>
        </div>
      `,
      footerButtons: [
        { label: '查看美术资源画廊', primary: false, onClick: () => this.openAssetGalleryModal() },
        { label: '开始打牌', primary: true, onClick: () => this.close() }
      ]
    });

    this.bodyEl.querySelectorAll('.settle-kick-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        soundFX.playCardClick();
        const targetSeat = Number(btn.dataset.seat);
        this.close();
        window.__WS_CLIENT__?.send('KICK_PLAYER', { seatIndex: targetSeat });
      });
    });
  }

  openSettingsModal() {
    const scene = this.getScene();
    const isMuted = soundFX.muted;
    const cardBack = scene?.cardBackFrame || 'card_back';
    const fastMode = Boolean(scene?.fastShowdown);

    this.open({
      title: '⚙ 茶楼牌局设置',
      bodyHtml: `
        <div class="setting-row">
          <div>
            <strong>国风合成音效（Web Audio）</strong>
            <div style="font-size:13px;color:var(--text-muted);">包含发牌摩擦、选牌落子、比牌鼓点、打枪火铳与古筝和弦</div>
          </div>
          <button id="set-toggle-sound" class="gf-btn">${isMuted ? '🔇 已静音（点击开启）' : '🔊 开启中（点击静音）'}</button>
        </div>
        <div class="setting-row">
          <div>
            <strong>扑克牌背主题皮肤</strong>
            <div style="font-size:13px;color:var(--text-muted);">实时切换全场对手扇形牌背纹理</div>
          </div>
          <button id="set-toggle-back" class="gf-btn">${cardBack === 'card_back' ? '🟦 经典皇家宝蓝' : '🟥 尊享赤金祥云'}</button>
        </div>
        <div class="setting-row">
          <div>
            <strong>比牌与打枪动画节奏</strong>
            <div style="font-size:13px;color:var(--text-muted);">控制逐墩开牌与筹码结算动画播放速度</div>
          </div>
          <button id="set-toggle-speed" class="gf-btn">${fastMode ? '⚡ 极速开牌' : '🎬 标准沉浸节奏'}</button>
        </div>
        <div class="setting-row">
          <div>
            <strong>AI 美术资源流水线画廊</strong>
            <div style="font-size:13px;color:var(--text-muted);">检视全部独立透明 WebP 图层、4角色×4表情立绘与打包图集</div>
          </div>
          <button id="set-open-gallery" class="gf-btn">🎨 打开素材画廊</button>
        </div>
      `,
      footerButtons: [
        {
          label: scene?.isMultiplayer ? '🚪 离开房间回大厅' : '🔄 重新洗牌开新局',
          primary: false,
          onClick: () => {
            this.close();
            if (scene?.isMultiplayer) {
              window.__WS_CLIENT__?.send('LEAVE_ROOM', {});
            } else {
              scene?.startNewRound(false);
            }
          }
        },
        { label: '完成', primary: true, onClick: () => this.close() }
      ]
    });

    document.getElementById('set-toggle-sound')?.addEventListener('click', (e) => {
      const m = soundFX.toggleMute();
      e.currentTarget.textContent = m ? '🔇 已静音（点击开启）' : '🔊 开启中（点击静音）';
    });
    document.getElementById('set-toggle-back')?.addEventListener('click', (e) => {
      if (!scene) return;
      const next = scene.cardBackFrame === 'card_back' ? 'card_back_gold' : 'card_back';
      scene.setCardBackSkin(next);
      e.currentTarget.textContent = next === 'card_back' ? '🟦 经典皇家宝蓝' : '🟥 尊享赤金祥云';
    });
    document.getElementById('set-toggle-speed')?.addEventListener('click', (e) => {
      if (!scene) return;
      scene.fastShowdown = !scene.fastShowdown;
      e.currentTarget.textContent = scene.fastShowdown ? '⚡ 极速开牌' : '🎬 标准沉浸节奏';
    });
    document.getElementById('set-open-gallery')?.addEventListener('click', () => {
      this.openAssetGalleryModal();
    });
  }

  openRoundResultModal(summary, roundInfo, scoresMap, onNextRound, customNames = null, hostKickMeta = null) {
    const names = customNames || { hero: '我（本家）', ajie: '榕城阿杰', sanfang: '三坊七巷', laolin: '马尾老林' };
    const formatCards = (arr) =>
      arr
        .map((c) => {
          const isRed = c.suit === 'heart' || c.suit === 'diamond';
          return `<span style="color:${isRed ? '#ff6f6f' : '#e5ebf5'};font-weight:600;margin-right:4px;">${SUIT_SYMBOL[c.suit]}${c.rank}</span>`;
        })
        .join('');

    const orderedIds = Object.keys(summary.results).sort(
      (a, b) => summary.results[b].netWater - summary.results[a].netWater
    );

    const rowsHtml = orderedIds
      .map((id, idx) => {
        const r = summary.results[id];
        const plan = summary.playersMap[id];
        const wSign = r.netWater > 0 ? `+${r.netWater}` : `${r.netWater}`;
        const cSign = r.coinDelta > 0 ? `+${r.coinDelta.toLocaleString()}` : r.coinDelta.toLocaleString();
        const cls = r.netWater >= 0 ? 'water-pos' : 'water-neg';
        const crown = idx === 0 ? '👑 ' : '';
        const shootTag = r.shotOthers > 0 ? `<span class="badge-tag">🔫 打枪 ×${r.shotOthers}</span>` : '';
        const hrTag = summary.homerunWinner === id ? `<span class="badge-tag" style="background:#a81c1c;color:#fff;">🔥 全垒打</span>` : '';
        const spTag = r.evals.special ? `<span class="badge-tag" style="background:#6e4312;color:#ffe799;">📢 ${r.evals.special.name}</span>` : '';
        const surrTag = r.evals.isSurrendered
          ? `<span class="badge-tag" style="background:#6e2222;color:#ffd6d6;">🏳️ 认输投降 (${summary.surrenderDoubledByHomerun ? '全垒打翻倍 -6水/家' : '-3水/家'})</span>`
          : '';
        const foulTag = r.evals.isFoul ? `<span class="badge-tag" style="background:#8b1e1e;color:#ffe2e2;">⚠️ 倒水 (按被打枪×2)</span>` : '';
        const brokeTag = summary.brokeSpectatorPosKeys?.includes(id)
          ? `<span class="badge-tag" style="background:#7a2318;color:#ffd8d2;">💸 筹码输光·已转观战</span>`
          : '';
        const rkChange = summary.rankChangesByPos?.[id];
        const rkSeatMeta = summary.seatRanksByPos?.[id];
        const rkTag = rkChange
          ? `<span class="${rkChange.rpDelta >= 0 ? 'rank-delta-pos' : 'rank-delta-neg'}">${rkChange.tierAfter.badge} ${rkChange.tierAfter.name} (${rkChange.rpDelta >= 0 ? `+${rkChange.rpDelta}` : rkChange.rpDelta} RP)${
              rkChange.promoted ? ' 🎉升段!' : rkChange.demoted ? ' ⬇降段' : ''
            }</span>`
          : rkSeatMeta && summary.isRanked
          ? `<span class="badge-tag">${rkSeatMeta.rankBadge} ${rkSeatMeta.rankName}</span>`
          : '';

        const kickSeatIdx =
          hostKickMeta?.isHost &&
          hostKickMeta.posToSeat?.[id] !== undefined &&
          id !== 'bottom' &&
          !summary.brokeSpectatorPosKeys?.includes(id)
            ? hostKickMeta.posToSeat[id]
            : null;
        const kickBtnHtml = kickSeatIdx !== null
          ? `<button class="gf-btn danger settle-kick-btn" data-seat="${kickSeatIdx}" style="padding:2px 9px;font-size:11px;margin-left:8px;">🦵 踢出</button>`
          : '';

        return `
          <tr>
            <td><strong>${crown}${names[id] || id}</strong>${rkTag}${shootTag}${hrTag}${spTag}${surrTag}${foulTag}${brokeTag}${kickBtnHtml}<div style="font-size:12px;color:var(--text-muted);">当前总分：${Number(scoresMap?.[id] ?? 0).toLocaleString()}</div></td>
            <td><span class="badge-tag">${r.evals.head.name}</span> ${formatCards(plan.head)}</td>
            <td><span class="badge-tag">${r.evals.mid.name}</span> ${formatCards(plan.mid)}</td>
            <td><span class="badge-tag">${r.evals.tail.name}</span> ${formatCards(plan.tail)}</td>
            <td class="${cls}">${wSign} 水<div style="font-size:12px;">(${cSign})</div></td>
          </tr>
        `;
      })
      .join('');

    const baodaoSweepNote = summary.anyBaodaoDeclared
      ? `<div style="margin-top:10px;padding:10px 14px;border-radius:10px;background:rgba(255,204,102,0.12);border:1px solid rgba(255,212,118,0.45);font-size:14px;color:#ffeab3;">
           📢 <strong>报到结算生效：</strong> 报到玩家按报到水数与各家结算，其余未报到玩家之间继续正常逐墩比牌计分！
         </div>`
      : '';

    const shootSummary =
      summary.shootouts.length > 0
        ? `<div style="margin-top:12px;padding:10px 14px;border-radius:10px;background:rgba(247,215,136,0.08);border:1px solid rgba(247,215,136,0.3);font-size:14px;">
             🔫 <strong>本局打枪记录：</strong> ${summary.shootouts
               .map((s) => `${names[s.shooter]} 打枪 ${names[s.target]}（额外 +${s.bonusWater} 水）`)
               .join('； ')}
             ${summary.homerunWinner ? ` · 🔥 <strong>${names[summary.homerunWinner]} 达成全垒打通杀全场！${summary.surrenderDoubledByHomerun ? '（同时投降玩家向其余每家赔付再翻倍为 6 水/家！）' : ''}</strong>` : ''}
           </div>`
        : '';

    const brokeSpectatorNote =
      summary.brokeSpectatorNicknames?.length > 0
        ? `<div style="margin-top:10px;padding:10px 14px;border-radius:10px;background:rgba(180,45,35,0.18);border:1px solid rgba(255,145,130,0.45);font-size:14px;color:#ffd8d0;">
             💸 <strong>筹码输光转观战：</strong> 「${summary.brokeSpectatorNicknames.join('」、「')}」场上筹码已输光（0 金币），不能继续参战，已自动转为观战席！
           </div>`
        : '';

    const achUnlockNote =
      summary.myNewlyUnlocked?.length > 0
        ? `<div style="margin-top:10px;padding:10px 14px;border-radius:10px;background:rgba(247,215,136,0.14);border:1px solid rgba(255,215,120,0.65);font-size:13.5px;color:#fff0bd;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
             <div style="display:flex;flex-direction:column;gap:4px;flex:1;min-width:220px;">
               <div>🏆 <strong>本局解锁新成就：</strong></div>
               ${summary.myNewlyUnlocked
                 .map((a) => {
                   const desc = a.desc || ACHIEVEMENT_MAP.get(a.id)?.desc || '';
                   return `<div style="font-size:12.5px;line-height:1.45;">• ${a.icon || '🏆'} <strong>【${a.name}】</strong>${desc ? `：${desc}` : ''} <span style="color:#9ef5b8;font-weight:700;">(+${Number(a.rewardCoins || 0).toLocaleString()} 金币)</span></div>`;
                 })
                 .join('')}
             </div>
             <button id="settle-open-ach-btn" class="gf-btn primary" style="padding:5px 13px;font-size:12px;">🎁 去领奖励</button>
           </div>`
        : '';

    const isMatchEnd = roundInfo.current >= roundInfo.total;
    const isSpectator = Boolean(this.getScene()?.isSpectator);
    const isBrokeUser = (window.__WS_CLIENT__?.user?.coins ?? 1) <= 0;
    const hasOpenSeat = Boolean(window.__AUTH_LOBBY_UI__?.currentRoom?.seats?.some((s) => s === null));

    const footerButtons = isSpectator
      ? isBrokeUser
        ? [
            { label: '👁 留在房间观战', primary: true, onClick: () => this.close() },
            {
              label: '🚪 返回大厅领补给',
              primary: false,
              onClick: () => {
                this.close();
                window.__WS_CLIENT__?.send('LEAVE_ROOM', {});
              }
            }
          ]
        : [
            { label: '👁 继续旁观', primary: !hasOpenSeat, onClick: () => this.close() },
            ...(hasOpenSeat
              ? [
                  {
                    label: '🪑 入座参战下一局',
                    primary: true,
                    onClick: () => {
                      this.close();
                      window.__WS_CLIENT__?.send('TAKE_SEAT', {});
                    }
                  }
                ]
              : [])
          ]
      : [
          { label: '留在牌桌看牌', primary: false, onClick: () => this.close() },
          {
            label: isMatchEnd ? '🎉 开启新一轮 10 局赛' : `▶ 继续第 ${roundInfo.current + 1} 局`,
            primary: true,
            onClick: () => {
              this.close();
              onNextRound?.(isMatchEnd);
            }
          }
        ];

    const myRk = summary.myRankChange;
    const rankSettleNote =
      summary.isRanked && myRk
        ? `<div style="margin-top:10px;padding:11px 14px;border-radius:12px;background:linear-gradient(135deg, rgba(108, 28, 22, 0.45), rgba(32, 16, 10, 0.85));border:1.5px solid ${
            myRk.promoted ? '#ffd966' : 'rgba(255,148,118,0.65)'
          };display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
             <div style="flex:1;min-width:220px;">
               <div style="font-size:14px;font-weight:800;color:#ffe699;">
                 ⚔️ 排位赛段位结算：${myRk.tierAfter.badge} <span style="color:${myRk.tierAfter.color};">${myRk.tierAfter.name}</span>
                 <span class="${myRk.rpDelta >= 0 ? 'rank-delta-pos' : 'rank-delta-neg'}" style="font-size:12px;">${myRk.rpDelta >= 0 ? `+${myRk.rpDelta}` : myRk.rpDelta} RP</span>
                 ${myRk.promoted ? `<span style="color:#ffe47a;margin-left:6px;">🎉 恭喜晋级【${myRk.tierAfter.name}】！</span>` : myRk.demoted ? `<span style="color:#ff9e93;margin-left:6px;">⬇ 降级至【${myRk.tierAfter.name}】</span>` : ''}
               </div>
               <div style="font-size:12px;color:#e8d8bc;margin-top:3px;">
                 当前排位分：<strong>${myRk.rpAfter} RP</strong>（原 ${myRk.rpBefore}）${
                   myRk.reasons?.length ? ` · 加成明细：${myRk.reasons.join(' / ')}` : ''
                 }${myRk.nextTierName ? ` · 距「${myRk.nextTierName}」还差 ${myRk.rpToNext} 分` : ' · 已登顶闽江雀神！'}
               </div>
               <div class="rank-prog-bar" style="max-width:300px;"><div style="width:${myRk.pct}%;"></div></div>
             </div>
             <button id="settle-open-rank-btn" class="gf-btn ranked" style="padding:5px 13px;font-size:12px;">🏆 查看段位榜</button>
           </div>`
        : '';

    this.open({
      title: summary.isRanked
        ? `⚔️ 排位赛 · 第 ${roundInfo.current} / ${roundInfo.total} 局 · 比牌与段位结算`
        : `🏆 第 ${roundInfo.current} / ${roundInfo.total} 局 · 比牌结算战报`,
      bodyHtml: `
        <table class="settle-table">
          <thead>
            <tr>
              <th>玩家</th>
              <th>头墩 (3张)</th>
              <th>中墩 (5张)</th>
              <th>尾墩 (5张)</th>
              <th>本局得失</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        ${rankSettleNote}
        ${baodaoSweepNote}
        ${shootSummary}
        ${brokeSpectatorNote}
        ${achUnlockNote}
      `,
      footerButtons
    });

    this.bodyEl.querySelector('#settle-open-rank-btn')?.addEventListener('click', () => {
      soundFX.playCardClick();
      this.openRankedModal('leaderboard');
    });

    if (summary.isRanked && myRk && (myRk.promoted || myRk.demoted) && !myRk._ceremonyShown) {
      myRk._ceremonyShown = true;
      this.showRankChangeAnimation(myRk);
    }

    this.bodyEl.querySelector('#settle-open-ach-btn')?.addEventListener('click', () => {
      soundFX.playCardClick();
      this.openAchievementsModal('all');
    });

    this.bodyEl.querySelectorAll('.settle-kick-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        soundFX.playCardClick();
        const targetSeat = Number(btn.dataset.seat);
        this.close();
        window.__WS_CLIENT__?.send('KICK_PLAYER', { seatIndex: targetSeat });
      });
    });
  }

  openAssetGalleryModal(initialTab = 'layers') {
    const tabs = [
      { id: 'layers', label: '🏞️ 场景与独立透明层' },
      { id: 'chars', label: '👥 四角色 × 4表情一致性立绘' },
      { id: 'atlases', label: '🧩 自动打包 WebP 图集 (Atlases)' }
    ];

    const renderTabContent = (tabId) => {
      if (tabId === 'layers') {
        return `
          <div class="gallery-grid">
            <div class="gallery-item wide">
              <img src="assets/standalone/teahouse_bg.webp" alt="茶楼空背景" />
              <div class="gallery-caption"><strong>teahouse_bg.webp</strong> (1920×1080) · 独立无桌椅江畔茶楼夜景</div>
            </div>
            <div class="gallery-item wide">
              <img src="assets/standalone/poker_table.webp" alt="独立椭圆牌桌" />
              <div class="gallery-caption"><strong>poker_table.webp</strong> (透明 Alpha) · 38°统一透视胡桃木绿绒牌桌</div>
            </div>
            <div class="gallery-item wide">
              <img src="assets/standalone/bottom_console.webp" alt="底部弧形吧台" />
              <div class="gallery-caption"><strong>bottom_console.webp</strong> (1920×195 透明 Alpha) · 前景弧形操作台</div>
            </div>
            <div class="gallery-item wide">
              <img src="assets/standalone/modal_panel_frame.webp" alt="国风弹窗底框" />
              <div class="gallery-caption"><strong>modal_panel_frame.webp</strong> (1160×740 透明 Alpha) · 乌木鎏金回纹面板</div>
            </div>
          </div>
        `;
      }
      if (tabId === 'chars') {
        return `
          <div class="gallery-grid">
            <div class="gallery-item wide">
              <img src="assets/standalone/char_ajie_sheet.webp" alt="榕城阿杰4表情" />
              <div class="gallery-caption"><strong>榕城阿杰</strong> (normal / thinking / happy / surprised 四态一致立绘)</div>
            </div>
            <div class="gallery-item wide">
              <img src="assets/standalone/char_sanfang_sheet.webp" alt="三坊七巷4表情" />
              <div class="gallery-caption"><strong>三坊七巷</strong> (normal / thinking / happy / surprised 四态一致立绘)</div>
            </div>
            <div class="gallery-item wide">
              <img src="assets/standalone/char_laolin_sheet.webp" alt="马尾老林4表情" />
              <div class="gallery-caption"><strong>马尾老林</strong> (normal / thinking / happy / surprised 四态一致立绘)</div>
            </div>
            <div class="gallery-item wide">
              <img src="assets/standalone/char_hero_sheet.webp" alt="本家4表情" />
              <div class="gallery-caption"><strong>我（本家）</strong> (normal / thinking / happy / surprised 四态一致立绘)</div>
            </div>
          </div>
        `;
      }
      return `
        <div class="gallery-grid">
          <div class="gallery-item wide">
            <img src="assets/atlas/game_ui_atlas.webp" alt="UI与道具图集" style="max-height:240px;" />
            <div class="gallery-caption"><strong>game_ui_atlas.webp</strong> (45帧 · 318 KB) · 三向真皮椅、立体筹码、16头像、牌匾、按钮与玉印</div>
          </div>
          <div class="gallery-item wide">
            <img src="assets/atlas/vfx_badges_atlas.webp" alt="牌型与打枪特效图集" style="max-height:240px;" />
            <div class="gallery-caption"><strong>vfx_badges_atlas.webp</strong> (21帧 · 139 KB) · 14款牌型卷轴徽章、打枪黄金火铳、弹孔与全垒打横幅</div>
          </div>
          <div class="gallery-item" style="grid-column: 1 / -1;">
            <img src="assets/atlas/cards_atlas.webp" alt="程序化扑克图集" style="max-height:300px;" />
            <div class="gallery-caption"><strong>cards_atlas.webp</strong> (56帧 · 260 KB) · 52张程序化标准扑克 + 大小王 + 双主题雕花牌背</div>
          </div>
        </div>
      `;
    };

    const mountGallery = (activeId) => {
      const tabsHtml = tabs
        .map(
          (t) =>
            `<button class="gallery-tab ${t.id === activeId ? 'active' : ''}" data-tab="${t.id}">${t.label}</button>`
        )
        .join('');

      this.open({
        title: '🎨 福州十三水 AI Asset Pipeline 全量美术资源画廊 (146 帧)',
        bodyHtml: `<div class="gallery-tabs">${tabsHtml}</div><div id="gallery-content">${renderTabContent(activeId)}</div>`,
        footerButtons: [{ label: '返回牌局', primary: true, onClick: () => this.close() }]
      });

      this.bodyEl.querySelectorAll('.gallery-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          soundFX.playCardClick();
          mountGallery(btn.dataset.tab);
        });
      });
    };

    mountGallery(initialTab);
  }

  // ===========================================================================
  // ACHIEVEMENT SYSTEM: HALL MODAL, REWARD CLAIMING, TOASTS & OFFLINE STORAGE
  // ===========================================================================
  loadOfflineAchievementProfile() {
    try {
      const raw = localStorage.getItem(OFFLINE_ACH_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        ensureUserAchievementState(parsed);
        return parsed;
      }
    } catch {
      // fallback
    }
    const fresh = {
      coins: this.getScene()?.scores?.hero ?? 176800,
      gamesPlayed: 0,
      wins: 0,
      achievements: {},
      achievementStats: {}
    };
    ensureUserAchievementState(fresh);
    return fresh;
  }

  saveOfflineAchievementProfile(profile) {
    try {
      localStorage.setItem(OFFLINE_ACH_KEY, JSON.stringify(profile));
    } catch {
      // ignore quota errors
    }
  }

  getActiveAchievementProfile() {
    if (wsClient.user) {
      ensureUserAchievementState(wsClient.user);
      return { isOnline: true, profile: wsClient.user };
    }
    return { isOnline: false, profile: this.loadOfflineAchievementProfile() };
  }

  getUnclaimedCount() {
    const { profile } = this.getActiveAchievementProfile();
    return getUnclaimedAchievementCount(profile);
  }

  getActiveCurseTitleForUI() {
    const { profile } = this.getActiveAchievementProfile();
    return getActiveCurseTitle(profile);
  }

  recordOfflineRoundAchievements(metrics) {
    const profile = this.loadOfflineAchievementProfile();
    profile.coins = Math.max(0, Number(this.getScene()?.scores?.hero ?? profile.coins));
    profile.gamesPlayed = (profile.gamesPlayed || 0) + 1;
    if (metrics.isTopWinner) profile.wins = (profile.wins || 0) + 1;
    const unlocked = applyRoundMetricsToStats(profile, { ...metrics, alreadyIncremented: true });
    this.saveOfflineAchievementProfile(profile);
    this.getScene()?.updateAchievementHudBadge?.();
    if (unlocked.length > 0) {
      this.showAchievementUnlockedToasts(unlocked);
    }
    return unlocked;
  }

  claimOfflineAchievement({ achievementId, claimAll = false } = {}) {
    const profile = this.loadOfflineAchievementProfile();
    let totalReward = 0;
    const claimed = [];
    const tryClaim = (id) => {
      const def = ACHIEVEMENT_MAP.get(id);
      const rec = profile.achievements?.[id];
      if (!def || !rec || rec.claimed) return;
      rec.claimed = true;
      rec.claimedAt = Date.now();
      totalReward += def.rewardCoins;
      claimed.push(def);
    };
    if (claimAll) {
      Object.keys(profile.achievements || {}).forEach(tryClaim);
    } else if (achievementId) {
      tryClaim(achievementId);
    }
    if (totalReward > 0) {
      const scene = this.getScene();
      if (scene && !scene.isMultiplayer) {
        scene.scores.hero = (scene.scores.hero || 0) + totalReward;
        scene.seatWidgets?.bottom?.updateScore(scene.scores.hero);
        profile.coins = scene.scores.hero;
      } else {
        profile.coins = (profile.coins || 0) + totalReward;
      }
      const bonusUnlocked = ensureUserAchievementState(profile);
      this.saveOfflineAchievementProfile(profile);
      scene?.updateAchievementHudBadge?.();
      if (bonusUnlocked.length > 0) this.showAchievementUnlockedToasts(bonusUnlocked);
    }
    return { claimed, totalReward };
  }

  equipOfflineTitle(titleId = 'auto') {
    const profile = this.loadOfflineAchievementProfile();
    profile.equippedTitleId = titleId || 'auto';
    this.saveOfflineAchievementProfile(profile);
    return profile;
  }

  showAchievementUnlockedToasts(unlockedList = []) {
    if (!Array.isArray(unlockedList) || unlockedList.length === 0) return;
    const stack = document.getElementById('achievement-toast-stack');
    if (!stack) return;
    window.__MOBILE_ADAPTER__?.refreshLayout();
    soundFX.playWinGuzheng();

    unlockedList.forEach((ach, idx) => {
      setTimeout(() => {
        const toast = document.createElement('div');
        toast.className = 'ach-toast-item';
        const rarity = RARITY_META[ach.rarity] || RARITY_META.common;
        const descTxt = ach.desc || ACHIEVEMENT_MAP.get(ach.id)?.desc || '';
        const descLine = descTxt
          ? `<div class="ach-toast-desc" style="font-size:12.5px;color:#f5ead4;line-height:1.38;margin-top:2px;">${descTxt}</div>`
          : '';
        const titleGrantLine = ach.grantTitle
          ? ach.isNegative || ach.grantTitle.isNegative
            ? `<div style="font-size:12px;color:#ff94aa;font-weight:800;margin-top:2px;">☠️ 强制悬挂头像框上方 7 天：【${ach.grantTitle.badge} ${ach.grantTitle.title}】（可被新负向称号替代）</div>`
            : `<div style="font-size:12px;color:${ach.grantTitle.color};font-weight:700;margin-top:2px;">🎖️ 荣获限定称号：【${ach.grantTitle.badge} ${ach.grantTitle.title}】</div>`
          : '';
        toast.innerHTML = `
          <div style="font-size:28px;line-height:1;flex-shrink:0;">${ach.icon || '🏆'}</div>
          <div style="flex:1;min-width:0;">
            <div style="font-size:11.5px;color:${rarity.color};font-weight:700;letter-spacing:0.5px;">🏆 成就解锁 · ${rarity.label}</div>
            <div style="font-size:14.5px;font-weight:800;color:#ffe69b;">【${ach.name}】</div>
            ${descLine}
            ${titleGrantLine}
            <div style="font-size:11.5px;color:#d6c5a3;margin-top:2px;">点击领取 <strong style="color:#9ef5b8;">+${Number(ach.rewardCoins || 0).toLocaleString()} 金币</strong> 奖励</div>
          </div>
          <span class="gf-btn primary" style="padding:4px 10px;font-size:12px;pointer-events:none;flex-shrink:0;">查看</span>
        `;
        toast.addEventListener('click', () => {
          toast.remove();
          this.openAchievementsModal('all');
        });
        stack.appendChild(toast);
        setTimeout(() => {
          toast.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
          toast.style.opacity = '0';
          toast.style.transform = 'translateY(-14px)';
          setTimeout(() => toast.remove(), 320);
        }, 5600);
      }, idx * 240);
    });
  }

  openAchievementsModal(initialCategory = 'all') {
    const mount = (activeCat) => {
      const { isOnline, profile } = this.getActiveAchievementProfile();
      const view = buildAchievementViewData(profile);
      const activeCurse = getActiveCurseTitle(profile);
      const totalPct = Math.round((view.unlockedCount / Math.max(1, view.totalCount)) * 100);
      const activeTitleId = view.titleInfo.id;
      const unlockedTitleCnt = view.unlockedTitles.allUnlocked.length;
      const totalTitleCnt = RANK_TITLES.length + EXCLUSIVE_TITLES.length;

      const curseBannerHtml = activeCurse
        ? `<div class="curse-active-banner">
             ☠️ <strong>负向厄运称号强制生效中：</strong>
             <span style="color:#ffd3df;font-weight:800;">【${activeCurse.badge} ${this.escapeHtml(activeCurse.title)}】</span>
             已强制悬挂于您的头像框上方（剩余 <strong>${this.escapeHtml(activeCurse.remainingText)}</strong>，持续 7 天不可提前摘除，仅可被新解锁的负向称号替代！）
           </div>`
        : '';

      const allTabs = [
        ...ACHIEVEMENT_CATEGORIES,
        { id: 'titles', label: `🎖️ 称号墙 (${unlockedTitleCnt}/${totalTitleCnt})` }
      ];

      const tabsHtml = allTabs
        .map((cat) => {
          const isAct = cat.id === activeCat;
          let dot = '';
          if (cat.id !== 'titles') {
            const catItems = cat.id === 'all' ? view.items : view.items.filter((it) => it.category === cat.id);
            const catUnclaimed = catItems.filter((it) => it.unlocked && !it.claimed).length;
            if (catUnclaimed > 0) {
              dot = ` <span style="color:${isAct ? '#8f1310' : '#ff7e70'};font-weight:800;">(${catUnclaimed})</span>`;
            }
          }
          return `<button class="gallery-tab ${isAct ? 'active' : ''}" data-ach-cat="${cat.id}">${cat.label}${dot}</button>`;
        })
        .join('');

      let contentHtml = '';
      if (activeCat === 'titles') {
        const recMap = profile.achievements || {};
        const renderTitleCard = (t, unlocked, descTxt) => {
          const rarity = RARITY_META[t.rarity] || RARITY_META.common;
          const isCurseActiveThis = Boolean(activeCurse && activeCurse.id === t.id);
          const isEq = activeTitleId === t.id;
          const btnHtml = isCurseActiveThis
            ? `<span class="ach-status-claimed" style="color:#ff94aa;">☠️ 强制悬挂中 (${this.escapeHtml(activeCurse.remainingText)})</span>`
            : isEq
            ? `<span class="ach-status-claimed">✔ 佩戴中</span>`
            : unlocked
            ? `<button class="gf-btn primary ach-equip-title-btn" data-title-id="${t.id}" style="padding:4px 11px;font-size:12px;">✨ 佩戴</button>`
            : `<span class="ach-status-locked">🔒 未解锁</span>`;
          return `
            <div class="title-wall-card ${isEq || isCurseActiveThis ? 'equipped' : unlocked ? '' : 'locked'}" style="border-color:${
            isCurseActiveThis ? '#ff7c98' : unlocked ? rarity.border : 'rgba(212,166,80,0.2)'
          };">
              <div style="min-width:0;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <span style="font-size:14px;font-weight:800;color:${t.color};">${t.badge} ${t.title}</span>
                  <span class="ach-rarity-tag" style="color:${rarity.color};background:${rarity.bg};border:1px solid ${rarity.border};">${rarity.label}</span>
                </div>
                <div style="font-size:11.5px;color:var(--text-muted);margin-top:3px;">${descTxt}</div>
              </div>
              <div style="flex-shrink:0;">${btnHtml}</div>
            </div>
          `;
        };

        const exHtml = EXCLUSIVE_TITLES.map((t) =>
          renderTitleCard(t, Boolean(recMap[t.sourceAchievementId]), `达成高难成就「${t.sourceAchievementName}」`)
        ).join('');
        const rankHtml = RANK_TITLES.map((r) =>
          renderTitleCard(r, view.unlockedCount >= r.minUnlocked, `累计解锁 ${r.minUnlocked} 项成就自动晋升`)
        ).join('');

        contentHtml = `
          <div class="title-wall-section">
            <h4>🔥 高难度专属限定称号（${view.unlockedTitles.exList.length} / ${EXCLUSIVE_TITLES.length} 已解锁）</h4>
            <div class="title-wall-grid">${exHtml}</div>
          </div>
          <div class="title-wall-section">
            <h4>🏅 成就阶位称号（${view.unlockedTitles.rankList.length} / ${RANK_TITLES.length} 已晋升）</h4>
            <div class="title-wall-grid">${rankHtml}</div>
          </div>
        `;
      } else {
        const filtered = activeCat === 'all' ? view.items : view.items.filter((it) => it.category === activeCat);
        const cardsHtml = filtered
          .map((it) => {
            const rarity = RARITY_META[it.rarity] || RARITY_META.common;
            const cardStateCls = `${it.unlocked ? (it.claimed ? 'claimed' : 'unclaimed') : 'locked'} rarity-${it.rarity}${
              it.isNegative || it.category === 'curse' ? ' is-curse' : ''
            }`;
            const grantHtml = it.grantTitle
              ? `<div class="ach-grant-title-line" style="color:${it.grantTitle.color};border-color:${rarity.border};">🎖️ 限定称号：${it.grantTitle.badge} ${it.grantTitle.title}</div>`
              : '';
            const isEquippedThis = it.grantTitle && activeTitleId === it.grantTitle.id;
            const equipInline =
              it.unlocked && it.grantTitle
                ? isEquippedThis
                  ? `<span class="ach-status-claimed" style="font-size:11px;margin-right:6px;">已佩戴</span>`
                  : `<button class="gf-btn ach-equip-title-btn" data-title-id="${it.grantTitle.id}" style="padding:3px 9px;font-size:11px;margin-right:4px;">✨ 佩戴称号</button>`
                : '';

            const actionHtml =
              it.unlocked && !it.claimed
                ? `<div style="display:flex;align-items:center;">${equipInline}<button class="gf-btn primary ach-claim-one-btn" data-ach-id="${it.id}" style="padding:4px 12px;font-size:12px;">🎁 领取</button></div>`
                : it.claimed
                ? `<div style="display:flex;align-items:center;">${equipInline}<span class="ach-status-claimed">✔ 已领取</span></div>`
                : `<span class="ach-status-locked">进行中</span>`;

            return `
              <div class="ach-card ${cardStateCls}" style="border-color:${it.unlocked || it.rarity === 'mythic' ? rarity.border : 'rgba(212,166,80,0.22)'};">
                <div class="ach-icon-box" style="border-color:${rarity.border};background:${rarity.bg};">${it.icon}</div>
                <div class="ach-card-body">
                  <div class="ach-card-head">
                    <span class="ach-card-name">${it.name}</span>
                    <span class="ach-rarity-tag" style="color:${rarity.color};background:${rarity.bg};border:1px solid ${rarity.border};">${rarity.label}</span>
                  </div>
                  <div class="ach-card-desc">${it.desc}</div>
                  ${grantHtml}
                  <div class="ach-prog-row">
                    <div class="ach-prog-bar"><div style="width:${it.pct}%;"></div></div>
                    <span class="ach-prog-num">${it.progress.toLocaleString()} / ${it.target.toLocaleString()}</span>
                  </div>
                  <div class="ach-card-foot">
                    <span class="ach-reward-pill">🪙 +${it.rewardCoins.toLocaleString()} 金币</span>
                    ${actionHtml}
                  </div>
                </div>
              </div>
            `;
          })
          .join('');
        contentHtml = `<div class="ach-grid">${cardsHtml}</div>`;
      }

      const claimAllBtnHtml =
        view.unclaimedCount > 0
          ? `<button id="ach-claim-all-btn" class="gf-btn primary" style="padding:8px 16px;font-size:13px;">✨ 一键全领 (${view.unclaimedCount}项 · +${view.unclaimedCoins.toLocaleString()} 金币)</button>`
          : `<span style="font-size:13px;color:var(--text-muted);">挑战神话级成就，解锁稀有专属称号！</span>`;

      this.open({
        title: `🏆 闽江茶楼 · 成就殿堂与称号馆`,
        bodyHtml: `
          <div class="ach-summary-bar">
            <div class="ach-summary-left">
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <span class="ach-title-pill" style="color:${view.titleInfo.color};font-size:13px;">${view.titleInfo.badge} 当前佩戴：${view.titleInfo.title}</span>
                <span style="font-size:13px;color:var(--text-cream);">已解锁 <strong style="color:var(--gold-bright);">${view.unlockedCount} / ${view.totalCount}</strong> (${totalPct}%)</span>
              </div>
              <div class="ach-summary-progress"><div style="width:${totalPct}%;"></div></div>
            </div>
            <div>${claimAllBtnHtml}</div>
          </div>
          <div class="gallery-tabs">${tabsHtml}</div>
          ${curseBannerHtml}
          ${contentHtml}
        `,
        footerButtons: [{ label: '关闭成就殿堂', primary: true, onClick: () => this.close() }]
      });

      this.bodyEl.querySelectorAll('[data-ach-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          soundFX.playCardClick();
          mount(btn.dataset.achCat);
        });
      });

      const handleClaim = async (opts) => {
        try {
          if (isOnline) {
            const res = await wsClient.claimAchievement(opts);
            soundFX.playWinGuzheng();
            window.__AUTH_LOBBY_UI__?.renderUserHeader(res.user);
            this.getScene()?.updateAchievementHudBadge?.();
            this.getScene()?.showCenterToast(`🎉 已领取成就奖励 +${res.totalReward.toLocaleString()} 金币！`, '#9BF5B4');
            if (res.bonusUnlocked?.length > 0) {
              this.showAchievementUnlockedToasts(res.bonusUnlocked);
            }
          } else {
            const res = this.claimOfflineAchievement(opts);
            if (res.totalReward > 0) {
              soundFX.playWinGuzheng();
              this.getScene()?.showCenterToast(`🎉 已领取单机成就奖励 +${res.totalReward.toLocaleString()} 金币！`, '#9BF5B4');
            }
          }
          mount(activeCat);
        } catch (err) {
          soundFX.playErrorBuzz();
          this.getScene()?.showCenterToast(err.message || '领取失败', '#FF8B80');
        }
      };

      const handleEquipTitle = async (titleId) => {
        try {
          if (isOnline) {
            const updated = await wsClient.equipTitle(titleId);
            soundFX.playCardPlace();
            window.__AUTH_LOBBY_UI__?.renderUserHeader(updated);
            this.getScene()?.showCenterToast(
              `🎖️ 已佩戴称号：${updated.achievementTitle.badge} ${updated.achievementTitle.title}`,
              '#FFE699'
            );
          } else {
            this.equipOfflineTitle(titleId);
            soundFX.playCardPlace();
          }
          mount(activeCat);
        } catch (err) {
          soundFX.playErrorBuzz();
          this.getScene()?.showCenterToast(err.message || '切换称号失败', '#FF8B80');
        }
      };

      this.bodyEl.querySelector('#ach-claim-all-btn')?.addEventListener('click', () => handleClaim({ claimAll: true }));
      this.bodyEl.querySelectorAll('.ach-claim-one-btn').forEach((btn) => {
        btn.addEventListener('click', () => handleClaim({ achievementId: btn.dataset.achId }));
      });
      this.bodyEl.querySelectorAll('.ach-equip-title-btn').forEach((btn) => {
        btn.addEventListener('click', () => handleEquipTitle(btn.dataset.titleId));
      });
    };

    mount(initialCategory);
  }

  escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  collectFeedbackClientMeta() {
    const authOpen = document.getElementById('auth-screen')?.classList.contains('active');
    const lobbyOpen = document.getElementById('lobby-screen')?.classList.contains('active');
    const scene = this.getScene();
    const room = window.__AUTH_LOBBY_UI__?.currentRoom || null;
    const view = authOpen
      ? '登录页'
      : lobbyOpen
      ? '联机大厅'
      : scene?.isMultiplayer
      ? '联机牌桌'
      : '单机牌桌';
    return {
      view,
      roomId: room?.id || '',
      roomMode: room ? `${room.ruleMode || 'classic'}/${room.maxSeats || 4}人` : '',
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      isMobileRotated: Boolean(window.__MOBILE_ADAPTER__?.isRotatedPortrait),
      userAgent: (navigator.userAgent || '').slice(0, 160)
    };
  }

  formatFeedbackTime(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return '';
    }
  }

  saveLocalFeedbackBackup(entry) {
    try {
      const raw = localStorage.getItem(OFFLINE_FEEDBACK_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      arr.unshift(entry);
      localStorage.setItem(OFFLINE_FEEDBACK_KEY, JSON.stringify(arr.slice(0, 50)));
    } catch {
      // ignore storage errors
    }
  }

  loadLocalFeedbackBackup() {
    try {
      const raw = localStorage.getItem(OFFLINE_FEEDBACK_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  openFeedbackModal(initialTab = 'submit') {
    let activeTab = initialTab === 'history' ? 'history' : 'submit';
    let selectedCategory = 'feature';
    let historyScope = wsClient.token ? 'mine' : 'all';
    let draftContent = '';
    let draftContact = '';
    let includeMeta = true;
    let submitting = false;

    const mount = (flashMsg = '', flashType = '') => {
      const tabsHtml = `
        <div class="gallery-tabs">
          <button class="gallery-tab ${activeTab === 'submit' ? 'active' : ''}" data-fb-tab="submit">✍️ 提交反馈</button>
          <button class="gallery-tab ${activeTab === 'history' ? 'active' : ''}" data-fb-tab="history">📜 反馈记录</button>
        </div>
      `;

      if (activeTab === 'submit') {
        const meta = this.collectFeedbackClientMeta();
        const catBtnsHtml = FEEDBACK_CATS.map(
          (c) =>
            `<button type="button" class="fb-cat-pill ${selectedCategory === c.id ? 'active' : ''}" data-fb-cat="${c.id}">${c.label}</button>`
        ).join('');

        this.open({
          title: '📮 闽江茶楼 · 意见反馈箱',
          bodyHtml: `
            ${tabsHtml}
            <p style="font-size:13px;color:var(--text-muted);margin-bottom:10px;">
              无论是发现牌型/界面 Bug、想加新玩法（如马牌、癞子、新成就），还是手感优化建议，都欢迎随时告诉我们，所有反馈都会完整保存并逐条查看！
            </p>
            <div style="font-size:13px;color:var(--gold-bright);margin-bottom:6px;font-weight:600;">1. 选择反馈类型</div>
            <div class="fb-cat-row">${catBtnsHtml}</div>
            <div style="font-size:13px;color:var(--gold-bright);margin-bottom:6px;font-weight:600;">2. 详细描述（必填）</div>
            <textarea id="fb-content-input" class="fb-textarea" maxlength="1000" placeholder="请尽量说明遇到的情况、期望的玩法或优化建议（例如：在手机竖屏理牌时… / 希望增加马牌规则…）">${this.escapeHtml(draftContent)}</textarea>
            <div class="fb-meta-row">
              <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                <input id="fb-include-meta" type="checkbox" ${includeMeta ? 'checked' : ''} />
                <span>附带当前场景与屏幕信息（${this.escapeHtml(meta.view)} · ${this.escapeHtml(meta.viewport)}${meta.roomId ? ` · 房号${this.escapeHtml(meta.roomId)}` : ''}）</span>
              </label>
              <span id="fb-char-count">${draftContent.length} / 1000</span>
            </div>
            <div style="margin-top:11px;">
              <label for="fb-contact-input" style="display:block;font-size:13px;color:var(--gold-bright);margin-bottom:5px;font-weight:600;">3. 联系方式或称呼（选填）</label>
              <input id="fb-contact-input" class="gf-input" type="text" maxlength="100" placeholder="微信号 / 邮箱 / 备注昵称（仅开发者可见，方便回访沟通）" value="${this.escapeHtml(draftContact)}" />
            </div>
            <div id="fb-form-msg" class="fb-msg ${flashType}">${this.escapeHtml(flashMsg)}</div>
          `,
          footerButtons: [
            { label: '关闭', primary: false, onClick: () => this.close() },
            {
              label: '📮 提交反馈',
              primary: true,
              onClick: async () => {
                if (submitting) return;
                const contentEl = this.bodyEl.querySelector('#fb-content-input');
                const contactEl = this.bodyEl.querySelector('#fb-contact-input');
                const metaEl = this.bodyEl.querySelector('#fb-include-meta');
                const msgEl = this.bodyEl.querySelector('#fb-form-msg');
                draftContent = (contentEl?.value || '').trim();
                draftContact = (contactEl?.value || '').trim();
                includeMeta = Boolean(metaEl?.checked);

                if (draftContent.length < 2) {
                  soundFX.playErrorBuzz();
                  if (msgEl) {
                    msgEl.className = 'fb-msg err';
                    msgEl.textContent = '请至少输入 2 个字的反馈内容再提交～';
                  }
                  contentEl?.focus();
                  return;
                }

                submitting = true;
                if (msgEl) {
                  msgEl.className = 'fb-msg';
                  msgEl.textContent = '正在提交至茶楼意见箱…';
                }

                const payload = {
                  category: selectedCategory,
                  content: draftContent,
                  contact: draftContact,
                  clientMeta: includeMeta ? this.collectFeedbackClientMeta() : null
                };

                try {
                  const res = await wsClient.submitFeedback(payload);
                  soundFX.playWinGuzheng();
                  if (res?.feedback) this.saveLocalFeedbackBackup(res.feedback);
                  draftContent = '';
                  submitting = false;
                  this.getScene()?.showCenterToast?.('📮 感谢反馈！已收录至茶楼意见箱', '#9BF5B4');
                  mount('✅ 感谢您的宝贵反馈！已成功提交并收录，我们会认真查看并持续优化。', 'ok');
                } catch (err) {
                  submitting = false;
                  const isNetFail = /Failed to fetch|NetworkError|Load failed/i.test(err?.message || '');
                  if (isNetFail) {
                    const catObj = FEEDBACK_CATS.find((c) => c.id === selectedCategory) || FEEDBACK_CATS[4];
                    this.saveLocalFeedbackBackup({
                      id: `local_${Date.now()}`,
                      category: selectedCategory,
                      categoryLabel: catObj.label,
                      content: draftContent,
                      contact: draftContact,
                      nickname: wsClient.user?.nickname || '本地茶客',
                      createdAt: Date.now()
                    });
                    draftContent = '';
                    soundFX.playCardPlace();
                    mount('⚠ 当前暂未连上服务器，已为您暂存到本地记录中。', 'ok');
                  } else {
                    soundFX.playErrorBuzz();
                    if (msgEl) {
                      msgEl.className = 'fb-msg err';
                      msgEl.textContent = err?.message || '提交失败，请稍后重试';
                    }
                  }
                }
              }
            }
          ]
        });

        this.bodyEl.querySelectorAll('[data-fb-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            soundFX.playCardClick();
            draftContent = this.bodyEl.querySelector('#fb-content-input')?.value || '';
            draftContact = this.bodyEl.querySelector('#fb-contact-input')?.value || '';
            includeMeta = Boolean(this.bodyEl.querySelector('#fb-include-meta')?.checked);
            activeTab = btn.dataset.fbTab;
            mount();
          });
        });

        this.bodyEl.querySelectorAll('[data-fb-cat]').forEach((btn) => {
          btn.addEventListener('click', () => {
            soundFX.playCardClick();
            selectedCategory = btn.dataset.fbCat;
            this.bodyEl.querySelectorAll('[data-fb-cat]').forEach((el) => {
              el.classList.toggle('active', el.dataset.fbCat === selectedCategory);
            });
          });
        });

        const contentInput = this.bodyEl.querySelector('#fb-content-input');
        const charCountEl = this.bodyEl.querySelector('#fb-char-count');
        contentInput?.addEventListener('input', () => {
          draftContent = contentInput.value;
          if (charCountEl) charCountEl.textContent = `${draftContent.length} / 1000`;
        });
      } else {
        this.open({
          title: '📮 闽江茶楼 · 意见反馈箱',
          bodyHtml: `
            ${tabsHtml}
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <div style="display:flex;gap:6px;">
                <button type="button" class="fb-cat-pill ${historyScope === 'mine' ? 'active' : ''}" data-fb-scope="mine">我的提交</button>
                <button type="button" class="fb-cat-pill ${historyScope === 'all' ? 'active' : ''}" data-fb-scope="all">全部茶友反馈</button>
              </div>
              <span id="fb-total-hint" style="font-size:12px;color:var(--text-muted);">正在加载反馈记录…</span>
            </div>
            <div id="fb-history-list" class="fb-list">
              <div class="fb-empty">正在读取茶楼意见箱…</div>
            </div>
          `,
          footerButtons: [
            { label: '✍️ 再写一条反馈', primary: false, onClick: () => { activeTab = 'submit'; mount(); } },
            { label: '关闭', primary: true, onClick: () => this.close() }
          ]
        });

        this.bodyEl.querySelectorAll('[data-fb-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            soundFX.playCardClick();
            activeTab = btn.dataset.fbTab;
            mount();
          });
        });

        this.bodyEl.querySelectorAll('[data-fb-scope]').forEach((btn) => {
          btn.addEventListener('click', () => {
            soundFX.playCardClick();
            historyScope = btn.dataset.fbScope;
            mount();
          });
        });

        const listEl = this.bodyEl.querySelector('#fb-history-list');
        const totalHintEl = this.bodyEl.querySelector('#fb-total-hint');
        const renderItems = (items, totalCount) => {
          if (totalHintEl) {
            totalHintEl.textContent = `茶楼累计已收录 ${Number(totalCount || items.length)} 条玩家反馈`;
          }
          if (!listEl) return;
          if (!items || items.length === 0) {
            listEl.innerHTML = `<div class="fb-empty">${
              historyScope === 'mine' ? '您暂未提交过反馈，欢迎切回「提交反馈」畅所欲言～' : '意见箱目前空空如也，来做第一个建言献策的茶友吧！'
            }</div>`;
            return;
          }
          listEl.innerHTML = items
            .map((it) => {
              const catLabel = this.escapeHtml(it.categoryLabel || '💬 反馈');
              const nick = this.escapeHtml(it.nickname || '茶楼访客');
              const timeTxt = this.escapeHtml(this.formatFeedbackTime(it.createdAt));
              const contentHtml = this.escapeHtml(it.content);
              return `
                <div class="fb-item">
                  <div class="fb-item-head">
                    <span><span class="badge-tag" style="margin-left:0;margin-right:6px;">${catLabel}</span><strong style="color:var(--gold-bright);">${nick}</strong></span>
                    <span>${timeTxt}</span>
                  </div>
                  <div class="fb-item-content">${contentHtml}</div>
                </div>
              `;
            })
            .join('');
        };

        wsClient
          .fetchFeedbackList({ mine: historyScope === 'mine', limit: 60 })
          .then((res) => {
            let items = res.items || [];
            if (historyScope === 'mine' && !wsClient.token && items.length === 0) {
              items = this.loadLocalFeedbackBackup();
            }
            renderItems(items, res.stats?.total ?? items.length);
          })
          .catch(() => {
            const localItems = this.loadLocalFeedbackBackup();
            renderItems(localItems, localItems.length);
          });
      }
    };

    mount();
  }

  openRankedModal(initialTab = 'overview') {
    let activeTab = ['overview', 'leaderboard', 'tiers'].includes(initialTab) ? initialTab : 'overview';

    const mount = () => {
      const user = wsClient.user;
      const rk = user?.rankInfo || {
        ...getRankInfoByRp(INITIAL_RANK_RP),
        seasonName: RANK_SEASON_NAME,
        peakRp: INITIAL_RANK_RP,
        peakTierName: '青铜 III',
        peakTierBadge: '🥉',
        games: 0,
        wins: 0,
        winRate: 0,
        winStreak: 0,
        bestWinStreak: 0,
        homeruns: 0,
        shootouts: 0,
        history: []
      };

      const tabsHtml = `
        <div class="gallery-tabs">
          <button class="gallery-tab ${activeTab === 'overview' ? 'active' : ''}" data-rk-tab="overview">⚔️ 排位参战</button>
          <button class="gallery-tab ${activeTab === 'leaderboard' ? 'active' : ''}" data-rk-tab="leaderboard">🏆 全服段位榜</button>
          <button class="gallery-tab ${activeTab === 'tiers' ? 'active' : ''}" data-rk-tab="tiers">📊 段位体系与战绩</button>
        </div>
      `;

      if (activeTab === 'overview') {
        const nextLine = rk.nextTierName
          ? `距离晋级 <strong>${rk.nextTierBadge || ''} ${this.escapeHtml(rk.nextTierName)}</strong> 还差 <strong style="color:#ffe47a;">${rk.rpToNext} RP</strong>`
          : `🐉 <strong>已登顶本赛季最高段位「闽江雀神」！</strong>`;

        this.open({
          title: `⚔️ 闽江茶楼 · 十三水排位赛（${this.escapeHtml(rk.seasonName || RANK_SEASON_NAME)}）`,
          bodyHtml: `
            ${tabsHtml}
            <div class="rank-hero-card">
              <div style="display:flex;align-items:center;gap:14px;flex:1;min-width:240px;">
                <div class="rank-emblem-circle" style="border-color:${rk.color};">${rk.badge}</div>
                <div style="flex:1;min-width:0;">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span style="font-size:20px;font-weight:800;color:${rk.color};">${this.escapeHtml(rk.name)}</span>
                    <span class="badge-tag" style="margin-left:0;font-size:12px;">${rk.rp} RP</span>
                  </div>
                  <div style="font-size:12.5px;color:#ead9bc;margin-top:4px;">${nextLine}</div>
                  <div class="rank-prog-bar"><div style="width:${rk.pct}%;"></div></div>
                </div>
              </div>
              <div style="display:grid;grid-template-columns:repeat(3,auto);gap:10px 18px;font-size:12.5px;color:var(--text-muted);">
                <div>排位总局<div style="font-size:15px;font-weight:700;color:var(--text-cream);">${rk.games} 局</div></div>
                <div>排位胜率<div style="font-size:15px;font-weight:700;color:#98f5b4;">${rk.winRate}%</div></div>
                <div>最高连胜<div style="font-size:15px;font-weight:700;color:#ffd966;">${rk.bestWinStreak} 连胜</div></div>
                <div>历史最高<div style="font-size:13.5px;font-weight:700;color:var(--gold-bright);">${rk.peakTierBadge} ${this.escapeHtml(rk.peakTierName)}</div></div>
                <div>排位打枪<div style="font-size:15px;font-weight:700;color:#ffb48a;">${rk.shootouts} 次</div></div>
                <div>排位全垒打<div style="font-size:15px;font-weight:700;color:#ff867c;">${rk.homeruns} 次</div></div>
              </div>
            </div>

            <div class="rank-rules-box">
              <div><strong>⚔️ 排位赛三大铁律（公平硬核竞技）：</strong></div>
              <div>1. <strong>纯真人对战 · 严禁 AI</strong>：排位赛房间禁止添加或补满 AI 陪练，开赛必须全员真实玩家（≥2人即可开赛）。</div>
              <div>2. <strong>纯手动理牌 · 严禁自动理牌</strong>：排位赛强制关闭自动理牌功能，服务器不下发推荐摆牌方案，全凭真实牌技对决。</div>
              <div>3. <strong>实时升降段积分（RP）</strong>：每局根据净赢/输水数实时结算 RP；获得本局头名（+6）、打枪（+4/家）、全垒打（+12）、连胜（最高+12）额外加分，倒水额外扣分（-6），800 RP 青铜保底。</div>
            </div>

            <div class="rank-cta-row">
              <button id="rk-quick-4-btn" class="gf-btn ranked" style="padding:11px 14px;font-size:14px;">⚔️ 快速匹配排位（经典4人）</button>
              <button id="rk-quick-8-btn" class="gf-btn ranked" style="padding:11px 14px;font-size:14px;">🔥 快速匹配排位（4~8人五同）</button>
              <button id="rk-create-btn" class="gf-btn primary" style="padding:11px 14px;font-size:14px;">➕ 创建排位赛雅间</button>
            </div>
          `,
          footerButtons: [{ label: '关闭', primary: false, onClick: () => this.close() }]
        });

        this.bodyEl.querySelector('#rk-quick-4-btn')?.addEventListener('click', () => {
          soundFX.playWinGuzheng();
          this.close();
          wsClient.send('QUICK_MATCH_RANKED', { gameMode: 'classic4' });
        });
        this.bodyEl.querySelector('#rk-quick-8-btn')?.addEventListener('click', () => {
          soundFX.playWinGuzheng();
          this.close();
          wsClient.send('QUICK_MATCH_RANKED', { gameMode: 'ext8' });
        });
        this.bodyEl.querySelector('#rk-create-btn')?.addEventListener('click', () => {
          soundFX.playCardClick();
          window.__AUTH_LOBBY_UI__?.openCreateRoomModal(true);
        });
      } else if (activeTab === 'leaderboard') {
        this.open({
          title: `🏆 闽江茶楼 · 全服排位段位榜`,
          bodyHtml: `
            ${tabsHtml}
            <div id="rk-lb-summary" style="font-size:13px;color:var(--text-muted);margin-bottom:10px;">正在读取全服段位榜…</div>
            <div id="rk-lb-wrap" style="max-height:380px;overflow-y:auto;">
              <div class="fb-empty">正在加载排位榜单数据…</div>
            </div>
          `,
          footerButtons: [
            { label: '⚔️ 去打排位赛', primary: true, onClick: () => { activeTab = 'overview'; mount(); } },
            { label: '关闭', primary: false, onClick: () => this.close() }
          ]
        });

        wsClient
          .fetchRankedLeaderboard(50)
          .then((res) => {
            const sumEl = this.bodyEl.querySelector('#rk-lb-summary');
            const wrapEl = this.bodyEl.querySelector('#rk-lb-wrap');
            if (!wrapEl) return;
            const myPosTxt = res.myPosition
              ? `您当前全服第 <strong style="color:#ffd966;">#${res.myPosition}</strong> 名（${res.myRank?.badge || ''} ${this.escapeHtml(res.myRank?.name || '')} · ${res.myRank?.rp || 1000} RP）`
              : `您暂未上榜（完成 1 局排位赛即可登上全服段位榜！）`;
            if (sumEl) {
              sumEl.innerHTML = `${this.escapeHtml(res.seasonName || RANK_SEASON_NAME)} · 共 <strong>${res.totalRankedPlayers}</strong> 位排位选手 · ${myPosTxt}`;
            }

            if (!res.items || res.items.length === 0) {
              wrapEl.innerHTML = `<div class="fb-empty">本赛季全服排位榜虚位以待，快邀牌友打响第一局排位赛争抢榜首吧！</div>`;
              return;
            }
            const myId = wsClient.user?.id;
            const rows = res.items
              .map((p) => {
                const posMedal = p.position === 1 ? '🥇' : p.position === 2 ? '🥈' : p.position === 3 ? '🥉' : `#${p.position}`;
                const isMe = p.userId === myId;
                return `
                  <tr class="${isMe ? 'is-me' : ''}">
                    <td style="font-weight:800;color:${p.position <= 3 ? '#ffd966' : 'var(--text-cream)'};">${posMedal}</td>
                    <td>
                      <div style="display:flex;align-items:center;gap:8px;">
                        <div class="avatar-curse-wrap ${p.curseTitle ? 'has-curse' : ''}">
                          ${p.curseTitle ? `<span class="avatar-curse-tag visible" style="font-size:9.5px;padding:0 5px;top:-9px;">${p.curseTitle.badge} ${this.escapeHtml(p.curseTitle.title)}</span>` : ''}
                          <img src="assets/avatars/avatar_${this.escapeHtml(p.avatarId || 'hero')}.webp" style="width:28px;height:28px;border-radius:50%;" />
                        </div>
                        <div>
                          <div style="font-weight:700;color:var(--gold-bright);">${this.escapeHtml(p.nickname)}${isMe ? ' <span style="font-size:11px;color:#98f5b4;">(我)</span>' : ''}</div>
                          <div style="font-size:11px;color:${p.title?.color || '#c4b293'};">${p.title?.badge || ''} ${this.escapeHtml(p.title?.title || '')}</div>
                        </div>
                      </div>
                    </td>
                    <td style="font-weight:800;color:${p.rankColor};">${p.rankBadge} ${this.escapeHtml(p.rankName)}</td>
                    <td style="font-weight:800;color:#ffe69b;">${p.rp}</td>
                    <td>${p.winRate}% <span style="font-size:11px;color:var(--text-muted);">(${p.wins}胜/${p.games}局)</span></td>
                    <td>${p.bestWinStreak} 连胜</td>
                  </tr>
                `;
              })
              .join('');

            wrapEl.innerHTML = `
              <table class="rank-lb-table">
                <thead>
                  <tr>
                    <th>名次</th>
                    <th>牌手</th>
                    <th>当前段位</th>
                    <th>排位分</th>
                    <th>胜率</th>
                    <th>最高连胜</th>
                  </tr>
                </thead>
                <tbody>${rows}</tbody>
              </table>
            `;
          })
          .catch((err) => {
            const wrapEl = this.bodyEl.querySelector('#rk-lb-wrap');
            if (wrapEl) wrapEl.innerHTML = `<div class="fb-empty">读取榜单失败：${this.escapeHtml(err.message)}</div>`;
          });
      } else {
        const tierCardsHtml = RANK_MAJOR_SUMMARY.map((t) => {
          const isCur = rk.major === t.major;
          return `
            <div class="rank-tier-card ${isCur ? 'current' : ''}">
              <div style="font-size:28px;line-height:1;">${t.badge}</div>
              <div style="min-width:0;">
                <div style="font-size:14px;font-weight:800;color:${t.color};">${t.name}${isCur ? ' <span style="font-size:11px;color:#98f5b4;">(当前)</span>' : ''}</div>
                <div style="font-size:11.5px;color:var(--text-cream);">${t.range}</div>
                <div style="font-size:11px;color:var(--text-muted);">${t.divisions}</div>
              </div>
            </div>
          `;
        }).join('');

        const histHtml =
          rk.history?.length > 0
            ? rk.history
                .map((h) => {
                  const sign = h.delta >= 0 ? `+${h.delta}` : `${h.delta}`;
                  const wSign = h.netWater > 0 ? `+${h.netWater}` : `${h.netWater}`;
                  return `
                    <div class="fb-item" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                      <div>
                        <strong style="color:var(--gold-bright);">${h.rankBadge || ''} ${this.escapeHtml(h.rankName)}</strong>
                        <span class="${h.delta >= 0 ? 'rank-delta-pos' : 'rank-delta-neg'}">${sign} RP</span>
                        ${h.promoted ? '<span style="color:#ffe47a;font-size:12px;margin-left:5px;">🎉晋级</span>' : h.demoted ? '<span style="color:#ff9e93;font-size:12px;margin-left:5px;">⬇降段</span>' : ''}
                        <span style="font-size:12px;color:var(--text-muted);margin-left:8px;">净水 ${wSign} · 结余 ${h.rpAfter} RP · ${h.playerCount || 4}人${h.gameMode === 'ext8' ? '五同' : '经典'}</span>
                      </div>
                      <span style="font-size:11.5px;color:var(--text-muted);">${this.escapeHtml(this.formatFeedbackTime(h.ts))}</span>
                    </div>
                  `;
                })
                .join('')
            : `<div class="fb-empty">暂无排位战绩记录，快开启第一局纯真人排位赛吧！</div>`;

        this.open({
          title: `📊 排位段位体系与个人战绩`,
          bodyHtml: `
            ${tabsHtml}
            <h4 style="color:var(--gold-bright);font-size:14px;margin-bottom:8px;">🏅 八大竞技段位阶梯（青铜 → 闽江雀神）</h4>
            <div class="rank-tier-grid">${tierCardsHtml}</div>
            <h4 style="color:var(--gold-bright);font-size:14px;margin-bottom:8px;">📜 最近排位积分记录（最多展示 15 局）</h4>
            <div class="fb-list" style="max-height:220px;">${histHtml}</div>
          `,
          footerButtons: [
            { label: '⚔️ 返回排位参战', primary: true, onClick: () => { activeTab = 'overview'; mount(); } },
            { label: '关闭', primary: false, onClick: () => this.close() }
          ]
        });
      }

      this.bodyEl.querySelectorAll('[data-rk-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          soundFX.playCardClick();
          activeTab = btn.dataset.rkTab;
          mount();
        });
      });
    };

    mount();
  }

  closeRankChangeAnimation() {
    if (this.rankPromoTimer) {
      clearTimeout(this.rankPromoTimer);
      this.rankPromoTimer = null;
    }
    if (!this.rankPromoEl) return;
    this.rankPromoEl.classList.remove('open', 'stage-before', 'stage-after', 'mode-promote', 'mode-demote', 'is-major');
    this.rankPromoEl.innerHTML = '';
  }

  showRankPromotionAnimation(rankChange) {
    return this.showRankChangeAnimation(rankChange);
  }

  /**
   * Plays a full-screen Guofeng ceremony animation whenever the player promotes OR demotes in Ranked Mode.
   * Synchronizes with `MobileAdapter` so Portrait Table (+90deg), Landscape Table (0deg), and Desktop all align cleanly.
   */
  showRankChangeAnimation(rankChange) {
    if (!rankChange || (!rankChange.promoted && !rankChange.demoted)) return;
    const overlay = this.rankPromoEl || document.getElementById('rank-promo-overlay');
    if (!overlay) return;
    this.rankPromoEl = overlay;

    if (this.rankPromoTimer) {
      clearTimeout(this.rankPromoTimer);
      this.rankPromoTimer = null;
    }

    const isPromote = Boolean(rankChange.promoted);
    const before = rankChange.tierBefore || { badge: '🥉', name: '青铜 III', color: '#d4956a', major: 'bronze' };
    const after = rankChange.tierAfter || { badge: '🥈', name: '白银 III', color: '#d6e1ee', major: 'silver' };
    const isMajor =
      rankChange.isMajorChange !== undefined
        ? Boolean(rankChange.isMajorChange)
        : Boolean(before.major && after.major && before.major !== after.major);

    const ribbonText = isPromote
      ? isMajor
        ? '🌟 跨越至高大段 · 破境飞升 🌟'
        : '⚔️ 排位段位晋升 · 荣耀加冕'
      : isMajor
      ? '🌧️ 痛失大段 · 卧薪尝胆'
      : '📉 排位段位下降 · 重整旗鼓';

    const subText = isPromote
      ? isMajor
        ? '实力破境！全服茶友见证您的高光时刻，继续向闽江雀神迈进！'
        : '牌技精进势不可挡，保持手感冲击更高段位！'
      : isMajor
      ? '一时折戟无妨大局，稳住心态调整节奏，下局连胜打回来！'
      : '胜败乃兵家常事，复盘细节重整旗鼓，很快就能重返原段！';

    const btnLabel = isPromote ? '✨ 收下荣耀 · 查看战报' : '🔥 重整旗鼓 · 查看战报';
    const btnCls = isPromote ? 'gf-btn primary' : 'gf-btn';
    const deltaSign = rankChange.rpDelta >= 0 ? `+${rankChange.rpDelta}` : `${rankChange.rpDelta}`;
    const pct = Math.max(0, Math.min(100, Number(rankChange.pct ?? 50)));
    const nextHint = rankChange.nextTierName
      ? `距「${this.escapeHtml(rankChange.nextTierName)}」还差 ${Number(rankChange.rpToNext || 0)} RP`
      : '已登顶闽江雀神！';

    window.__MOBILE_ADAPTER__?.refreshLayout();
    if (isPromote) {
      soundFX.playRankPromotionFanfare(isMajor);
    } else {
      soundFX.playRankDemotionCue(isMajor);
    }

    overlay.className = `open ${isPromote ? 'mode-promote' : 'mode-demote'} stage-before${isMajor ? ' is-major' : ''}`;
    overlay.style.setProperty('--tier-color', after.color || '#ffe699');

    overlay.innerHTML = `
      <div class="rank-ceremony-stage">
        <div class="rank-sunburst"></div>
        <div class="rank-ceremony-ribbon">${ribbonText}</div>
        <div class="rank-emblem-stage">
          <div class="rank-shockwave"></div>
          <div class="rank-halo-outer"></div>
          <div class="rank-halo-inner"></div>
          <div id="rank-ceremony-emblem" class="rank-emblem-core">${before.badge}</div>
          <div id="rank-ceremony-particles" class="rank-particles-layer"></div>
        </div>
        <div id="rank-ceremony-title" class="rank-ceremony-title">${this.escapeHtml(before.name)}</div>
        <div class="rank-transition-pill">
          <span style="color:${before.color || '#c4b293'};">${before.badge} ${this.escapeHtml(before.name)}</span>
          <span style="color:${isPromote ? '#ffe47a' : '#ff8c84'};">${isPromote ? '━━▶' : '━━▼'}</span>
          <span style="color:${after.color || '#ffe699'};">${after.badge} ${this.escapeHtml(after.name)}</span>
        </div>
        <div class="rank-ceremony-rp">
          排位积分：<strong>${Number(rankChange.rpAfter || 1000)} RP</strong>
          <span class="${isPromote ? 'rank-delta-pos' : 'rank-delta-neg'}">${deltaSign} RP</span>
          <span style="font-size:12px;color:var(--text-muted);margin-left:6px;">(${nextHint})</span>
        </div>
        <div class="rank-prog-bar" style="max-width:300px;position:relative;z-index:2;">
          <div id="rank-ceremony-bar-fill" style="width:${isPromote ? '12' : '88'}%;transition:width 0.8s cubic-bezier(0.22, 0.9, 0.3, 1);"></div>
        </div>
        <div class="rank-ceremony-sub">${subText}</div>
        <button id="rank-ceremony-close-btn" class="${btnCls}" style="position:relative;z-index:2;padding:9px 26px;font-size:14.5px;">${btnLabel}</button>
      </div>
    `;

    const openedAt = Date.now();
    const dismiss = () => {
      soundFX.playCardClick();
      this.closeRankChangeAnimation();
    };
    overlay.querySelector('#rank-ceremony-close-btn')?.addEventListener('click', dismiss);
    overlay.onclick = (e) => {
      if (e.target === overlay && Date.now() - openedAt > 550) {
        dismiss();
      }
    };

    // Phase 2 (~680ms): Breakthrough / Shatter transition to new rank emblem + particle burst!
    this.rankPromoTimer = setTimeout(() => {
      if (!overlay.classList.contains('open')) return;
      overlay.classList.remove('stage-before');
      overlay.classList.add('stage-after');

      const emblemEl = overlay.querySelector('#rank-ceremony-emblem');
      const titleEl = overlay.querySelector('#rank-ceremony-title');
      const fillEl = overlay.querySelector('#rank-ceremony-bar-fill');
      const particlesEl = overlay.querySelector('#rank-ceremony-particles');

      if (emblemEl) emblemEl.textContent = after.badge;
      if (titleEl) titleEl.textContent = after.name;
      if (fillEl) fillEl.style.width = `${pct}%`;

      if (particlesEl) {
        const count = isPromote ? (isMajor ? 34 : 24) : (isMajor ? 28 : 20);
        const promoteColors = ['#ffe98a', '#ffd052', '#ff8c42', '#fff7d4', after.color || '#ffd966'];
        const demoteColors = ['#9fb4d4', '#7084a6', '#d4dce8', '#ff8880', '#586985'];
        const frag = document.createDocumentFragment();
        for (let i = 0; i < count; i++) {
          const dot = document.createElement('span');
          dot.className = `rank-particle ${isPromote ? 'promote' : 'demote'}`;
          if (isPromote) {
            const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.25;
            const dist = 75 + Math.random() * (isMajor ? 145 : 105);
            dot.style.setProperty('--dx', `${Math.round(Math.cos(angle) * dist)}px`);
            dot.style.setProperty('--dy', `${Math.round(Math.sin(angle) * dist)}px`);
            dot.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 360)}deg`);
            dot.style.setProperty('--psize', `${Math.round(5 + Math.random() * 6)}px`);
            dot.style.setProperty('--pdelay', `${(Math.random() * 0.14).toFixed(2)}s`);
            dot.style.setProperty('--pcolor', promoteColors[i % promoteColors.length]);
          } else {
            const sx = Math.round((Math.random() - 0.5) * 90);
            const sy = Math.round((Math.random() - 0.5) * 44);
            const dx = Math.round((Math.random() - 0.5) * 60);
            const dy = Math.round(90 + Math.random() * 115);
            dot.style.setProperty('--sx', `${sx}px`);
            dot.style.setProperty('--sy', `${sy}px`);
            dot.style.setProperty('--dx', `${dx}px`);
            dot.style.setProperty('--dy', `${dy}px`);
            dot.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 260)}deg`);
            dot.style.setProperty('--psize', `${Math.round(5 + Math.random() * 5)}px`);
            dot.style.setProperty('--pdelay', `${(Math.random() * 0.22).toFixed(2)}s`);
            dot.style.setProperty('--pcolor', demoteColors[i % demoteColors.length]);
          }
          frag.appendChild(dot);
        }
        particlesEl.innerHTML = '';
        particlesEl.appendChild(frag);
      }
    }, 680);
  }
}
