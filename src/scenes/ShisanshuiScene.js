import Phaser from 'phaser';
import {
  dealFourHands,
  sortCardsDesc,
  sortCardsBySuit,
  fillRemainingSlotsRandomly,
  evaluateTier,
  validateArrangement,
  findBestArrangements,
  settleFourPlayerRound
} from '../engine/ShisanshuiEngine.js';
import { soundFX } from '../audio/SoundManager.js';
import { wsClient } from '../net/WsClient.js';
import { PracticeComparison } from '../ui/PracticeComparison.js';

/**
 * Full Playable Single-Player & WebSocket Real-Time Multiplayer Fuzhou Shisanshui Scene
 * Supports:
 *   - Relative 4-Seat Rotation Mapping (`bottom` = always local player, `right` = +1, `top` = +2, `left` = +3)
 *   - Real-time WebSocket room state synchronization, countdown timer, ready/submitted jade stamps,
 *     live chat bubbles & character expressions, authoritative server deal & 4-player showdown!
 *   - Seamless Offline Practice Mode (`?offline=1` or "单机练习速玩")
 */
const POS_KEYS = ['bottom', 'right', 'top', 'left'];
const POS_KEYS_8 = ['bottom', 'p8_1', 'p8_2', 'p8_3', 'p8_4', 'p8_5', 'p8_6', 'p8_7'];
const ALL_WIDGET_KEYS = ['bottom', 'right', 'top', 'left', 'p8_1', 'p8_2', 'p8_3', 'p8_4', 'p8_5', 'p8_6', 'p8_7'];

export class ShisanshuiScene extends Phaser.Scene {
  constructor() {
    super({ key: 'ShisanshuiScene' });
    this.isMultiplayer = false;
    this.isSpectator = false;
    this.mpRoom = null;
    this.gameMode = 'classic4';
    this.maxPlayers = 4;
    this.disableAutoArrange = false;
    this.myUserId = null;
    this.mySeatIndex = 0;
    this.activePosKeys = [...POS_KEYS];

    this.handCards = [];
    this.currentHandData = [];
    this.tierSlots = { head: [], mid: [], tail: [] };
    this.tierBadgeSprites = {};
    this.sortBySuit = false;
    this.seatWidgets = {};      // keyed by 'bottom' | 'right' | 'top' | 'left'
    this.characterWidgets = {}; // legacy alias compatibility ('hero', 'ajie', 'sanfang', 'laolin')
    this.opponentDeckContainers = {};
    this.showdownLayer = null;
    this.vfxLayer = null;
    this.phase = 'arranging'; // 'waiting' | 'arranging' | 'showdown' | 'settled'

    this.roundCurrent = 3;
    this.roundTotal = 10;
    this.scores = {
      hero: 176800,
      sanfang: 86200,
      ajie: 128600,
      laolin: 203500
    };
    this.cardBackFrame = 'card_back';
    this.fastShowdown = false;
    this.aiPlans = {};
    this.smartPlans = [];
    this.smartPlanIdx = 0;
    this.deadlineTs = 0;
    this.surrenderDeadlineTs = 0;
    this.surrenderedSeatIndex = null;
    this.hasSubmittedMp = false;
    this.hasSurrendered = false;
    this.pendingActionMp = null;
    this.pendingActionTimer = null;
    this.isDraggingCard = false;
    this.surrenderFoldBanner = null;
    this.lastSurrenderUiKey = '';
  }

  preload() {
    this.load.image('teahouse_bg', 'assets/standalone/teahouse_bg.webp');
    this.load.image('poker_table', 'assets/standalone/poker_table.webp');
    this.load.image('bottom_console', 'assets/standalone/bottom_console.webp');
    this.load.image('modal_panel_frame', 'assets/standalone/modal_panel_frame.webp');

    for (const cid of ['ajie', 'sanfang', 'laolin', 'hero']) {
      this.load.atlas(
        `char_${cid}`,
        `assets/standalone/char_${cid}_sheet.webp`,
        `assets/standalone/char_${cid}_sheet.json`
      );
    }

    this.load.atlas('cards_atlas', 'assets/atlas/cards_atlas.webp', 'assets/atlas/cards_atlas.json');
    this.load.atlas('game_ui_atlas', 'assets/atlas/game_ui_atlas.webp', 'assets/atlas/game_ui_atlas.json');
    this.load.atlas('vfx_badges_atlas', 'assets/atlas/vfx_badges_atlas.webp', 'assets/atlas/vfx_badges_atlas.json');
  }

  create() {
    const W = 1920;
    const H = 1080;

    // 1. LAYER 0: Teahouse Background
    this.add.image(W * 0.5, H * 0.5, 'teahouse_bg').setDisplaySize(W, H).setDepth(0);

    this.add
      .particles(0, 0, 'game_ui_atlas', {
        frame: 'vfx_gold_particle',
        x: { min: 180, max: 1740 },
        y: { min: 50, max: 520 },
        scale: { start: 0.2, end: 0.04 },
        alpha: { start: 0.38, end: 0 },
        speedY: { min: -14, max: -4 },
        speedX: { min: -8, max: 8 },
        lifespan: 4800,
        frequency: 280,
        blendMode: 'ADD'
      })
      .setDepth(5);

    // 2. LAYER 10: Three Perspective Leather Armchairs
    this.chairTop = this.add.image(W * 0.5, 224, 'game_ui_atlas', 'chair_top').setScale(0.78, 0.72).setDepth(10);
    this.chairLeft = this.add.image(332, 376, 'game_ui_atlas', 'chair_left').setScale(0.78, 0.74).setDepth(10);
    this.chairRight = this.add.image(W - 332, 376, 'game_ui_atlas', 'chair_right').setScale(0.78, 0.74).setDepth(10);

    // Create procedural crisp gold-on-crimson badge texture for Five-of-a-Kind ("五同")
    this.createWutongBadgeTexture();

    // 3. LAYER 20: Independent Oval Mahogany & Emerald Felt Poker Table
    this.add.image(W * 0.5, 578, 'poker_table').setScale(1.03, 0.99).setDepth(20);

    // 4. LAYER 25: Shisanshui 3-Tier Arrangement Slots & Guide Panel
    this.playZoneContainer = this.add.container(0, 0).setDepth(25);
    this.createTablePlayZone();

    // 5. LAYER 30: Center Ceramic Chip Stacks & Showdown/VFX Containers
    this.centerChips = this.add
      .image(W * 0.5, 344, 'game_ui_atlas', 'chips_cluster')
      .setScale(0.76)
      .setDepth(30);

    this.showdownLayer = this.add.container(0, 0).setDepth(35);
    this.vfxLayer = this.add.container(0, 0).setDepth(86);

    // 6. LAYER 40: 4 Relative Table Positions ('top', 'left', 'right', 'bottom')
    this.createSeatWidget({
      posKey: 'top',
      legacyId: 'ajie',
      defaultAvatar: 'ajie',
      defaultName: '榕城阿杰',
      defaultScore: this.scores.ajie,
      avatarX: 904,
      avatarY: 94,
      pillSide: 'right',
      isHost: true,
      mood: 'normal',
      stampOffset: { x: 118, y: 54 },
      showdownOrigin: { x: 960, y: 246 }
    });

    this.createSeatWidget({
      posKey: 'left',
      legacyId: 'sanfang',
      defaultAvatar: 'sanfang',
      defaultName: '三坊七巷',
      defaultScore: this.scores.sanfang,
      avatarX: 358,
      avatarY: 254,
      pillSide: 'right',
      isHost: false,
      mood: 'normal',
      stampOffset: { x: 118, y: 54 },
      showdownOrigin: { x: 458, y: 425 }
    });

    this.createSeatWidget({
      posKey: 'right',
      legacyId: 'laolin',
      defaultAvatar: 'laolin',
      defaultName: '马尾老林',
      defaultScore: this.scores.laolin,
      avatarX: 1418,
      avatarY: 254,
      pillSide: 'right',
      isHost: false,
      mood: 'thinking',
      stampOffset: { x: 118, y: 54 },
      showdownOrigin: { x: 1462, y: 425 }
    });

    this.createSeatWidget({
      posKey: 'bottom',
      legacyId: 'hero',
      defaultAvatar: 'hero',
      defaultName: '我',
      defaultScore: this.scores.hero,
      avatarX: 116,
      avatarY: 754,
      pillSide: 'bottom',
      isHost: false,
      mood: 'normal',
      stampOffset: { x: 0, y: -66 },
      showdownOrigin: { x: 960, y: 635 }
    });

    // Additional 7 perimeter seat widgets for 4~8 Player Extended Mode (`POS_KEYS_8`: p8_1 .. p8_7)
    const ext8Seats = [
      { posKey: 'p8_1', avatar: 'laolin', avatarX: 1796, avatarY: 604, pillSide: 'bottom', showdownOrigin: { x: 1440, y: 618 } },
      { posKey: 'p8_2', avatar: 'ajie', avatarX: 1764, avatarY: 328, pillSide: 'bottom', showdownOrigin: { x: 1460, y: 435 } },
      { posKey: 'p8_3', avatar: 'sanfang', avatarX: 1295, avatarY: 90, pillSide: 'right', showdownOrigin: { x: 1300, y: 248 } },
      { posKey: 'p8_4', avatar: 'hero', avatarX: 878, avatarY: 86, pillSide: 'right', showdownOrigin: { x: 920, y: 242 } },
      { posKey: 'p8_5', avatar: 'ajie', avatarX: 458, avatarY: 90, pillSide: 'right', showdownOrigin: { x: 540, y: 248 } },
      { posKey: 'p8_6', avatar: 'sanfang', avatarX: 148, avatarY: 408, pillSide: 'bottom', showdownOrigin: { x: 460, y: 435 } },
      { posKey: 'p8_7', avatar: 'laolin', avatarX: 308, avatarY: 626, pillSide: 'bottom', showdownOrigin: { x: 480, y: 618 } }
    ];
    ext8Seats.forEach((cfg) => {
      this.createSeatWidget({
        posKey: cfg.posKey,
        legacyId: null,
        defaultAvatar: cfg.avatar,
        defaultName: '空位候客',
        defaultScore: 200000,
        avatarX: cfg.avatarX,
        avatarY: cfg.avatarY,
        pillSide: cfg.pillSide,
        isHost: false,
        mood: 'normal',
        stampOffset: cfg.pillSide === 'right' ? { x: 105, y: 48 } : { x: 0, y: -58 },
        showdownOrigin: cfg.showdownOrigin,
        compact: true
      });
      this.seatWidgets[cfg.posKey].container.setVisible(false);
    });

    // 7. LAYER 68: Foreground Curved Walnut Console Bar
    this.add.image(W * 0.5, H + 32, 'bottom_console').setOrigin(0.5, 1.0).setDepth(68);

    // 8. LAYER 70-75: Top HUD, Countdown Clock & Bottom Controls
    this.createTopHud();
    this.createBottomControls();
    this.setupDragAndKeyboard();

    // Countdown tick timer (250ms interval for crisp 10s surrender countdown)
    this.time.addEvent({
      delay: 250,
      loop: true,
      callback: () => this.updateCountdownDisplay()
    });

    // Initialize default showcase table underneath Login/Lobby (and directly playable in `?offline=1`!)
    this.startNewRound(true);

    window.__SHISANSHUI_SCENE__ = this;
    window.__SHISANSHUI_READY__ = true;
    window.dispatchEvent(new Event('shisanshui-ready'));

    // If WebSocket already joined/restored a room before WebGL finished booting, sync & replay buffered deal/spectate/showdown!
    const lobbyUI = window.__AUTH_LOBBY_UI__;
    if (lobbyUI?.currentRoom) {
      this.enterMultiplayerRoom(lobbyUI.currentRoom, wsClient.user?.id);
      if (lobbyUI.pendingDealPayload) {
        this.receiveMultiplayerDeal(lobbyUI.pendingDealPayload, lobbyUI.currentRoom, wsClient.user?.id);
        lobbyUI.pendingDealPayload = null;
      } else if (lobbyUI.pendingSpectatePayload) {
        this.receiveSpectatorRound(lobbyUI.pendingSpectatePayload, lobbyUI.currentRoom, wsClient.user?.id);
        lobbyUI.pendingSpectatePayload = null;
      } else if (lobbyUI.pendingShowdownPayload) {
        this.receiveMultiplayerShowdown(lobbyUI.pendingShowdownPayload, wsClient.user?.id);
        lobbyUI.pendingShowdownPayload = null;
      }
    }
  }

  createWutongBadgeTexture() {
    if (this.textures.exists('rank_wutong_tex')) return;
    const tex = this.textures.createCanvas('rank_wutong_tex', 136, 46);
    const ctx = tex.getContext();
    const grad = ctx.createLinearGradient(0, 0, 0, 46);
    grad.addColorStop(0, '#8f1812');
    grad.addColorStop(1, '#470907');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#ffd875';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(3, 3, 130, 40, 20);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff1b8';
    ctx.font = 'bold 24px "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('五同', 68, 24);
    tex.refresh();
  }

  applyBadgeFrame(sprite, badgeName) {
    if (badgeName === 'rank_wutong') {
      sprite.setTexture('rank_wutong_tex');
    } else {
      sprite.setTexture('vfx_badges_atlas', badgeName);
    }
  }

  // ===========================================================================
  // RELATIVE SEAT MAPPING FOR MULTIPLAYER (4-seat or 8-seat!)
  // ===========================================================================
  seatIndexToPosKey(seatIndex, maxSeats = this.maxPlayers) {
    if (maxSeats > 4) {
      const rel8 = (seatIndex - this.mySeatIndex + 8) % 8;
      return POS_KEYS_8[rel8];
    }
    const rel4 = (seatIndex - this.mySeatIndex + 4) % 4;
    return POS_KEYS[rel4]; // 0->bottom, 1->right, 2->top, 3->left
  }

  enterOfflineMode() {
    this.isMultiplayer = false;
    this.isSpectator = false;
    this.isRankedRoom = false;
    this.mpRoom = null;
    this.gameMode = 'classic4';
    this.maxPlayers = 4;
    this.disableAutoArrange = false;
    this.updateAutoArrangeButtonState();
    POS_KEYS_8.slice(1).forEach((k) => this.seatWidgets[k]?.container.setVisible(false));
    this.roomIdTxt?.setText('单机练习');
    this.modeTxt?.setText('玩法：十三水（经典）');
    this.playersCountTxt?.setText('人数：4/4');
    this.bottomControlsContainer?.setVisible(true);
    this.advanceToNextRound(true);
  }

  enterMultiplayerRoom(room, myUserId) {
    this.endPractice();
    this.isMultiplayer = true;
    this.mpRoom = room;
    this.myUserId = myUserId;
    this.leaveTableLabel.setText('离开雅间返回大厅');
    this.copyRoomIcon.setVisible(true);

    const mySeat = room.seats.find((s) => s && s.userId === myUserId);
    this.isSpectator = !mySeat;
    this.mySeatIndex = mySeat ? mySeat.seatIndex : 0;
    this.bottomControlsContainer?.setVisible(!this.isSpectator);

    if (room.phase === 'waiting') {
      this.phase = 'waiting';
      this.clearHandAndSlots();
      this.playZoneContainer.setVisible(false);
      this.rebuildOpponentDecks(false);
      this.showdownLayer.removeAll(true);
      this.vfxLayer.removeAll(true);
      if (this.winnerBurstSprite) {
        this.winnerBurstSprite.destroy();
        this.winnerBurstSprite = null;
      }
    }

    this.syncMultiplayerRoomState(room, myUserId);
  }

  syncMultiplayerRoomState(room, myUserId) {
    if (!room) return;
    this.isMultiplayer = true;
    this.mpRoom = room;
    this.isRankedRoom = Boolean(room.isRanked);
    this.gameMode = room.gameMode || 'classic4';
    this.maxPlayers = room.maxPlayers || room.seats.length || 4;
    this.disableAutoArrange = this.isRankedRoom ? true : room.disableAutoArrange !== false;
    this.updateAutoArrangeButtonState();
    if (myUserId) this.myUserId = myUserId;

    const mySeat = room.seats.find((s) => s && s.userId === this.myUserId);
    this.isSpectator = !mySeat;
    if (mySeat) this.mySeatIndex = mySeat.seatIndex;
    this.bottomControlsContainer?.setVisible(!this.isSpectator);

    const is8SeatMode = this.maxPlayers > 4;
    if (is8SeatMode) {
      ['right', 'top', 'left'].forEach((k) => this.seatWidgets[k]?.container.setVisible(false));
    } else {
      POS_KEYS_8.slice(1).forEach((k) => this.seatWidgets[k]?.container.setVisible(false));
    }

    const seatedCount = room.seats.filter(Boolean).length;
    const specCount = room.spectators?.length || 0;
    this.roomIdTxt?.setText(`房间：${room.id}${!this.isRankedRoom && is8SeatMode ? ' (8人)' : ''}`);
    this.modeTxt?.setText(
      this.isRankedRoom
        ? `⚔️ 排位${is8SeatMode ? '(8人)' : ''} · ${room.baseStake.toLocaleString()}/水`
        : `底注：${room.baseStake.toLocaleString()}/水`
    );
    this.playersCountTxt?.setText(
      specCount > 0 ? `人数：${seatedCount}/${this.maxPlayers} (${specCount}观战)` : `人数：${seatedCount}/${this.maxPlayers}`
    );
    this.roundText?.setText(`局数：第 ${room.roundCurrent}/${room.totalRounds} 局`);

    if (room.surrenderDeadlineTs !== undefined) {
      this.surrenderDeadlineTs = room.surrenderDeadlineTs;
    }
    if (room.surrenderedSeatIndex !== undefined) {
      this.surrenderedSeatIndex = room.surrenderedSeatIndex;
    }

    // Authoritatively synchronize local submission & surrender lock flags with server truth!
    // Prevents client/server desync if two players click Surrender simultaneously or a WS packet drops.
    if (room.phase === 'arranging' && mySeat) {
      const serverSubmitted = Boolean(mySeat.submitted);
      const serverSurrendered = Boolean(mySeat.surrendered);
      if (serverSubmitted || serverSurrendered) {
        this.clearPendingActionMp();
      }
      this.hasSubmittedMp = serverSubmitted;
      this.hasSurrendered = serverSurrendered;
    }

    // Update all relative seat widgets dynamically (`0..3` for 4p or `0..7` for 8p)
    for (let sIdx = 0; sIdx < this.maxPlayers; sIdx++) {
      const posKey = this.seatIndexToPosKey(sIdx, this.maxPlayers);
      const widget = this.seatWidgets[posKey];
      if (!widget) continue;
      const seatData = room.seats[sIdx];

      if (!seatData) {
        if (room.phase === 'waiting') {
          widget.container.setVisible(true).setAlpha(0.35);
          widget.setName('空位候客');
          widget.updateScore(0);
          widget.setHost(false);
          widget.setStamp(null);
          widget.setCurseTitle(null);
        } else {
          widget.container.setVisible(false);
          widget.setCurseTitle(null);
        }
      } else {
        widget.container.setVisible(true).setAlpha(seatData.online ? 1.0 : 0.6);
        const surrTag = seatData.surrendered && room.phase === 'arranging' ? ' [🏳️投降]' : '';
        const suffix = `${seatData.online ? '' : '(离线)'}${surrTag}`;
        widget.setIdentity(seatData.avatarId || 'hero', `${seatData.nickname}${suffix}`, seatData.coins);
        widget.setHost(seatData.userId === room.hostId);
        widget.setCurseTitle(seatData.curseTitle || null);

        if (room.phase === 'arranging') {
          if (seatData.surrendered) {
            widget.setMood('surprised');
            widget.setStamp('stamp_daoshui');
          } else if (seatData.submitted) {
            widget.setMood('normal');
            widget.setStamp('stamp_ready');
          } else {
            widget.setMood('thinking');
            widget.setStamp('stamp_thinking');
          }
        } else if (room.phase === 'waiting') {
          widget.setMood('normal');
          widget.setStamp(seatData.ready ? 'stamp_ready' : null);
        }
      }
    }

    if (room.phase === 'waiting') {
      this.phase = 'waiting';
      this.clearPendingActionMp();
      this.surrenderDeadlineTs = 0;
      this.surrenderedSeatIndex = null;
      this.hideSurrenderFoldBanner();
      this.playZoneContainer.setVisible(false);
      this.baodaoBanner?.setVisible(false);
      this.rebuildOpponentDecks(false);
      this.updateCountdownDisplay();
    } else if (room.phase === 'arranging' && this.hasSurrendered && !this.isSpectator) {
      this.renderSurrenderedFoldedWaitingState(room);
      this.updateCountdownDisplay();
    }
  }

  clearPendingActionMp() {
    this.pendingActionMp = null;
    if (this.pendingActionTimer) {
      clearTimeout(this.pendingActionTimer);
      this.pendingActionTimer = null;
    }
  }

  handleServerActionError() {
    if (!this.isMultiplayer) return;
    this.clearPendingActionMp();
    const mySeat = this.mpRoom?.seats?.find((s) => s && s.userId === this.myUserId);
    if (this.phase === 'arranging' && mySeat) {
      this.hasSubmittedMp = Boolean(mySeat.submitted);
      this.hasSurrendered = Boolean(mySeat.surrendered);
      if (!this.hasSubmittedMp && !this.hasSurrendered) {
        this.confirmBtnLabel?.setText('✔  确认摆牌');
        this.seatWidgets.bottom?.setStamp('stamp_thinking');
        this.hideSurrenderFoldBanner();
        this.playZoneContainer?.setVisible(true);
        this.updateBaodaoBanner();
      }
      this.updateCountdownDisplay();
    }
  }

  renderSurrenderedFoldedWaitingState(room = this.mpRoom) {
    this.isDraggingCard = false;
    this.clearHandAndSlots();
    this.playZoneContainer?.setVisible(false);
    this.baodaoBanner?.setVisible(false);

    const activeIndices = room?.activeSeatIndices || [0, 1, 2, 3];
    this.activePosKeys = activeIndices.map((sIdx) => this.seatIndexToPosKey(sIdx, this.maxPlayers));
    // Show folded card-back fan at bottom so the surrendered player clearly sees their hand is folded!
    this.rebuildOpponentDecks(true, this.activePosKeys, true);

    const doneCount = activeIndices.filter((idx) => Boolean(room?.seats?.[idx]?.submitted)).length;
    const totalCount = activeIndices.length;
    this.confirmBtnLabel?.setText(`🏳️ 已投降 (${doneCount}/${totalCount}就绪)`);

    if (!this.surrenderFoldBanner) {
      const c = this.add.container(960, 595).setDepth(78);
      const bg = this.add.graphics();
      bg.fillStyle(0x21110b, 0.92);
      bg.fillRoundedRect(-350, -44, 700, 88, 22);
      bg.lineStyle(2, 0xe8b26b, 0.9);
      bg.strokeRoundedRect(-350, -44, 700, 88, 22);
      const title = this.add
        .text(0, -14, '🏳️ 您已投降盖牌（本局向各家认输 3 水）', {
          fontFamily: '"PingFang SC", sans-serif',
          fontSize: '22px',
          fontStyle: 'bold',
          color: '#FFE09E'
        })
        .setOrigin(0.5);
      const sub = this.add
        .text(0, 18, '正在等待其余牌友完成理牌…', {
          fontFamily: '"PingFang SC", sans-serif',
          fontSize: '17px',
          color: '#D8C7A8'
        })
        .setOrigin(0.5);
      c.add([bg, title, sub]);
      c.__subTxt = sub;
      this.surrenderFoldBanner = c;
    }
    this.surrenderFoldBanner.__subTxt?.setText(
      `正在等待其余牌友完成理牌（当前进度 ${doneCount} / ${totalCount} 人已就绪）…`
    );
    this.surrenderFoldBanner.setVisible(true);
  }

  hideSurrenderFoldBanner() {
    this.surrenderFoldBanner?.setVisible(false);
  }

  receivePlayerSurrendered({ seatIndex, nickname }) {
    this.surrenderedSeatIndex = seatIndex;
    soundFX.playErrorBuzz();
    this.showCenterToast(`🏳️ 「${nickname}」选择投降！默认向各家认输 3 水`, '#FFD28A');
    this.updateCountdownDisplay();
  }

  /**
   * Spectator view of an active arranging round: shows card-back fans for ALL active players (including bottom!)
   * and live countdown timer, without exposing anyone's private cards!
   */
  receiveSpectatorRound(payload, room, myUserId) {
    if (payload.gameMode) this.gameMode = payload.gameMode;
    if (payload.maxPlayers) this.maxPlayers = payload.maxPlayers;
    if (room) this.syncMultiplayerRoomState(room, myUserId);
    this.isSpectator = true;
    this.phase = 'arranging';
    this.clearPendingActionMp();
    this.isDraggingCard = false;
    this.hideSurrenderFoldBanner();
    this.deadlineTs = payload.deadlineTs || Date.now() + 60000;
    this.surrenderDeadlineTs = payload.surrenderDeadlineTs || 0;
    this.surrenderedSeatIndex = payload.surrenderedSeatIndex ?? null;

    const activeIndices = payload.activeSeatIndices || [0, 1, 2, 3];
    this.activePosKeys = activeIndices.map((sIdx) => this.seatIndexToPosKey(sIdx, this.maxPlayers));

    if (this.winnerBurstSprite) {
      this.winnerBurstSprite.destroy();
      this.winnerBurstSprite = null;
    }
    this.showdownLayer.removeAll(true);
    this.vfxLayer.removeAll(true);
    this.heroOriginal13 = [];
    this.currentHandData = [];
    this.clearHandAndSlots();

    // Hide personal arrangement grid & bottom action buttons while spectating
    this.playZoneContainer.setVisible(false);
    this.baodaoBanner?.setVisible(false);
    this.bottomControlsContainer?.setVisible(false);

    // Show card-back fans for ALL active seated players (including 'bottom' seat 0!)
    this.rebuildOpponentDecks(true, this.activePosKeys, true);
    this.roundCurrent = payload.roundCurrent;
    this.roundTotal = payload.roundTotal;
    this.roundText?.setText(`局数：第 ${this.roundCurrent}/${this.roundTotal} 局`);
    this.updateCountdownDisplay();
  }

  receiveMultiplayerDeal(payload, room, myUserId) {
    if (payload.isRanked !== undefined) this.isRankedRoom = Boolean(payload.isRanked);
    if (payload.gameMode) this.gameMode = payload.gameMode;
    if (payload.maxPlayers) this.maxPlayers = payload.maxPlayers;
    if (payload.disableAutoArrange !== undefined) {
      this.disableAutoArrange = this.isRankedRoom ? true : Boolean(payload.disableAutoArrange);
    }
    this.isSpectator = false;
    this.clearPendingActionMp();
    this.isDraggingCard = false;
    this.handCollapsed = false;
    this.hideSurrenderFoldBanner();
    this.bottomControlsContainer?.setVisible(true);
    if (room) this.syncMultiplayerRoomState(room, myUserId);
    this.updateAutoArrangeButtonState();
    this.phase = 'arranging';
    this.hasSubmittedMp = Boolean(payload.alreadySubmitted);
    this.hasSurrendered = Boolean(payload.alreadySurrendered);
    this.deadlineTs = payload.deadlineTs || Date.now() + 300000;
    this.surrenderDeadlineTs = payload.surrenderDeadlineTs || 0;
    this.surrenderedSeatIndex = payload.surrenderedSeatIndex ?? null;

    const activeIndices = payload.activeSeatIndices || [0, 1, 2, 3];
    this.activePosKeys = activeIndices.map((sIdx) => this.seatIndexToPosKey(sIdx, this.maxPlayers));

    if (this.winnerBurstSprite) {
      this.winnerBurstSprite.destroy();
      this.winnerBurstSprite = null;
    }
    this.showdownLayer.removeAll(true);
    this.vfxLayer.removeAll(true);
    this.heroOriginal13 = [];
    this.currentHandData = [];
    this.clearHandAndSlots();

    this.playZoneContainer.setVisible(true);
    this.rebuildOpponentDecks(true, this.activePosKeys);
    this.roundCurrent = payload.roundCurrent;
    this.roundTotal = payload.roundTotal;
    this.roundText?.setText(`局数：第 ${this.roundCurrent}/${this.roundTotal} 局`);
    this.confirmBtnLabel?.setText(
      this.hasSurrendered ? '🏳️ 已投降认输…' : this.hasSubmittedMp ? '⏳ 等待牌友开牌…' : '✔  确认摆牌'
    );

    this.heroOriginal13 = [...payload.hand13];
    const activePlayerCount = activeIndices.length || 4;
    this.smartPlans = this.disableAutoArrange
      ? []
      : payload.smartPlans || findBestArrangements(this.heroOriginal13, this.gameMode, activePlayerCount);
    this.smartPlanIdx = 0;
    this.detectedSpecial = payload.detectedSpecial || null;
    this.updateBaodaoBanner();
    this.updateCountdownDisplay();

    soundFX.playDealCascade(7);
    const handCopy = payload.hand13.map((c) => ({ ...c, selected: false }));

    if (this.hasSurrendered) {
      this.renderSurrenderedFoldedWaitingState(room);
    } else if (this.hasSubmittedMp && payload.submittedPlan) {
      this.applyExplicitPlanToSlots(payload.submittedPlan);
    } else if (!this.hasSubmittedMp && payload.draft) {
      this.restoreDraftToSlots(handCopy, payload.draft);
    } else {
      this.currentHandData = handCopy;
      this.renderPlayerHand(this.currentHandData, false);
      if (this.detectedSpecial) {
        this.showCenterToast(
          `🎉 触发「${this.detectedSpecial.name}」！点击上方金色横幅可一键免摆报到 (+${this.detectedSpecial.water}水/家)`,
          '#FFE999'
        );
      }
    }
  }

  applyExplicitPlanToSlots(plan) {
    Object.values(this.tierSlots).forEach((slots) => {
      slots.forEach((s) => {
        s.placedSprite?.destroy();
        s.placedSprite = null;
        s.card = null;
      });
    });
    this.currentHandData = [];
    for (const key of ['head', 'mid', 'tail']) {
      (plan[key] || []).forEach((card, i) => {
        const slot = this.tierSlots[key][i];
        if (slot && card) {
          slot.card = card;
          this.bindPlacedSlotSprite(slot, key, i, card);
        }
      });
    }
    this.renderPlayerHand([], false);
  }

  restoreDraftToSlots(allCards13, draft) {
    const byId = new Map(allCards13.map((c) => [c.id, c]));
    const placedIds = new Set();
    for (const [key, maxLen] of [['head', 3], ['mid', 5], ['tail', 5]]) {
      const ids = Array.isArray(draft[key]) ? draft[key].slice(0, maxLen) : [];
      ids.forEach((cid, idx) => {
        if (byId.has(cid) && !placedIds.has(cid)) {
          placedIds.add(cid);
          const card = byId.get(cid);
          const slot = this.tierSlots[key][idx];
          slot.card = card;
          this.bindPlacedSlotSprite(slot, key, idx, card);
        }
      });
    }
    this.currentHandData = allCards13.filter((c) => !placedIds.has(c.id));
    this.renderPlayerHand(this.currentHandData, false);
  }

  receiveMultiplayerShowdown(payload, myUserId) {
    if (myUserId) this.myUserId = myUserId;
    if (payload.gameMode) this.gameMode = payload.gameMode;
    if (payload.maxPlayers) this.maxPlayers = payload.maxPlayers;
    this.phase = 'showdown';
    this.clearPendingActionMp();
    this.isDraggingCard = false;
    this.hideSurrenderFoldBanner();
    this.deadlineTs = 0;
    this.surrenderDeadlineTs = 0;
    this.countdownTxt?.setVisible(false);
    this.surrenderBtnContainer?.setVisible(false);
    this.baodaoBanner?.setVisible(false);
    this.specialBannerBtn.setVisible(false);
    this.validationBanner.setVisible(false);
    this.clearHandAndSlots();
    this.playZoneContainer.setVisible(false);
    this.rebuildOpponentDecks(false);
    ALL_WIDGET_KEYS.forEach((pk) => this.seatWidgets[pk]?.setStamp(null));

    const activeIndices = payload.activeSeatIndices || [0, 1, 2, 3];
    this.activePosKeys = activeIndices.map((sIdx) => this.seatIndexToPosKey(sIdx, this.maxPlayers));

    const relPlayersMap = {};
    const relResults = {};
    const customNames = {};
    const scoresForModal = {};
    const posToSeat = {};
    const rankChangesByPos = {};
    const seatRanksByPos = {};

    for (const sIdx of activeIndices) {
      const serverKey = `seat_${sIdx}`;
      const posKey = this.seatIndexToPosKey(sIdx, this.maxPlayers);
      posToSeat[posKey] = sIdx;
      relPlayersMap[posKey] = payload.playersMap[serverKey];
      relResults[posKey] = {
        ...payload.settlement.results[serverKey],
        id: posKey
      };
      const snap = payload.seatsSnapshot?.[sIdx];
      if (snap && this.seatWidgets[posKey]) {
        // Keep busted player's seat widget visible during the final round's showdown reveal & payout animation!
        this.seatWidgets[posKey].container.setVisible(true).setAlpha(1);
        this.seatWidgets[posKey].setIdentity(snap.avatarId || 'hero', snap.nickname, snap.coins);
        this.seatWidgets[posKey].setCurseTitle?.(snap.curseTitle || null);
      }
      customNames[posKey] = snap ? snap.nickname : this.seatWidgets[posKey]?.name || serverKey;
      scoresForModal[posKey] = payload.updatedScores[serverKey];
      if (snap?.rank) seatRanksByPos[posKey] = snap.rank;
      if (payload.rankChangesBySeat?.[serverKey]) {
        rankChangesByPos[posKey] = payload.rankChangesBySeat[serverKey];
      }
    }

    const relShootouts = (payload.settlement.shootouts || []).map((sh) => {
      const sIdx = Number(sh.shooter.split('_')[1]);
      const tIdx = Number(sh.target.split('_')[1]);
      return {
        shooter: this.seatIndexToPosKey(sIdx, this.maxPlayers),
        target: this.seatIndexToPosKey(tIdx, this.maxPlayers),
        bonusWater: sh.bonusWater
      };
    });

    const topSIdx = Number(payload.settlement.topWinner.split('_')[1]);
    const hrSIdx = payload.settlement.homerunWinner ? Number(payload.settlement.homerunWinner.split('_')[1]) : -1;
    const mySnapSeatIdx = payload.seatsSnapshot?.find((s) => s && s.userId === this.myUserId)?.seatIndex;
    const myEffectiveSeatKey = !this.isSpectator
      ? `seat_${this.mySeatIndex}`
      : mySnapSeatIdx !== undefined
      ? `seat_${mySnapSeatIdx}`
      : null;

    const mappedSettlement = {
      mode: this.gameMode,
      isRanked: Boolean(payload.isRanked || this.isRankedRoom),
      rankChangesByPos,
      seatRanksByPos,
      myRankChange: myEffectiveSeatKey ? payload.rankChangesBySeat?.[myEffectiveSeatKey] || null : null,
      anyBaodaoDeclared: Boolean(payload.settlement.anyBaodaoDeclared),
      anyBaodaoSweep: Boolean(payload.settlement.anyBaodaoSweep),
      surrenderDoubledByHomerun: Boolean(payload.settlement.surrenderDoubledByHomerun),
      surrenderedPlayer: payload.settlement.surrenderedPlayer
        ? this.seatIndexToPosKey(Number(payload.settlement.surrenderedPlayer.split('_')[1]), this.maxPlayers)
        : null,
      brokeSpectatorNicknames: payload.brokeSpectatorNicknames || [],
      brokeSpectatorPosKeys: (payload.brokeSpectatorSeats || []).map((sIdx) =>
        this.seatIndexToPosKey(Number(sIdx), this.maxPlayers)
      ),
      myNewlyUnlocked:
        !this.isSpectator && payload.unlockedBySeat?.[`seat_${this.mySeatIndex}`]
          ? payload.unlockedBySeat[`seat_${this.mySeatIndex}`]
          : payload.unlockedBySeat?.[`seat_${payload.seatsSnapshot?.find((s) => s && s.userId === this.myUserId)?.seatIndex}`] || [],
      activePosKeys: [...this.activePosKeys],
      playersMap: relPlayersMap,
      results: relResults,
      shootouts: relShootouts,
      topWinner: this.seatIndexToPosKey(topSIdx, this.maxPlayers),
      homerunWinner: hrSIdx >= 0 ? this.seatIndexToPosKey(hrSIdx, this.maxPlayers) : null,
      customNames,
      scoresForModal,
      hostKickMeta: {
        isHost: this.mpRoom?.hostId === this.myUserId,
        posToSeat
      },
      roundCurrent: payload.roundCurrent,
      roundTotal: payload.roundTotal
    };

    this.lastSettlement = mappedSettlement;
    this.runShowdownSequence(mappedSettlement);
  }

  receiveMultiplayerChat(chatPayload, myUserId) {
    if (myUserId) this.myUserId = myUserId;
    soundFX.playCardClick();
    if (chatPayload.isSpectator || chatPayload.seatIndex < 0) {
      this.showCenterToast(`💬 ${chatPayload.nickname}：${chatPayload.text}`, '#FFE8AD');
      return;
    }
    const posKey = this.seatIndexToPosKey(chatPayload.seatIndex, this.maxPlayers);
    this.displaySeatChatBubble(posKey, chatPayload.nickname, chatPayload.text, chatPayload.emote);
  }

  displaySeatChatBubble(posKey, senderName, text, emote) {
    const w = this.seatWidgets[posKey];
    if (!w) return;
    if (emote && ['normal', 'thinking', 'happy', 'surprised'].includes(emote)) {
      w.setMood(emote);
    }
    if (!text) return;

    const bx = Phaser.Math.Clamp(w.avatarX + (posKey === 'right' ? -130 : 120), 200, 1720);
    const by = Phaser.Math.Clamp(w.avatarY - 52, 58, 920);
    const bubble = this.add.container(bx, by).setDepth(105);
    const txtObj = this.add
      .text(0, 0, `${senderName}：${text}`, {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: '16px',
        color: '#FFF4D8',
        wordWrap: { width: 280 }
      })
      .setOrigin(0.5);

    const padW = txtObj.width + 28;
    const padH = txtObj.height + 18;
    const bg = this.add.graphics();
    bg.fillStyle(0x1e110a, 0.94);
    bg.fillRoundedRect(-padW * 0.5, -padH * 0.5, padW, padH, 14);
    bg.lineStyle(1.5, 0xe8b968, 0.9);
    bg.strokeRoundedRect(-padW * 0.5, -padH * 0.5, padW, padH, 14);

    bubble.add([bg, txtObj]);
    this.tweens.add({
      targets: bubble,
      y: by - 10,
      duration: 220,
      ease: 'Back.easeOut'
    });
    this.time.delayedCall(3200, () => bubble.destroy());
  }

  updateNetworkIndicator(connected, latencyMs) {
    if (!this.netStatusTxt) return;
    if (!this.isMultiplayer) {
      this.netStatusTxt.setVisible(false);
      return;
    }
    this.netStatusTxt.setVisible(true);
    this.netStatusTxt.setText(connected ? `● 联机 ${latencyMs}ms` : '○ 断线重连中…');
    this.netStatusTxt.setColor(connected ? '#88F2A6' : '#FF8A80');
  }

  updateCountdownDisplay() {
    if (this.countdownTxt) {
      if (this.phase !== 'arranging' || !this.deadlineTs) {
        this.countdownTxt.setVisible(false);
      } else {
        const sec = Math.max(0, Math.ceil((this.deadlineTs - Date.now()) / 1000));
        this.countdownTxt.setVisible(true);
        const fmt =
          sec >= 60
            ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
            : `${sec}s`;
        this.countdownTxt.setText(`⏳ ${fmt}`);
        this.countdownTxt.setColor(sec <= 15 ? '#FF7B72' : '#FFE49E');

        // Offline timeout: randomly fill any unfilled slots and start showdown!
        if (!this.isMultiplayer && sec <= 0 && this.phase === 'arranging') {
          const partial = {
            head: this.tierSlots.head.map((s) => s.card).filter(Boolean),
            mid: this.tierSlots.mid.map((s) => s.card).filter(Boolean),
            tail: this.tierSlots.tail.map((s) => s.card).filter(Boolean)
          };
          const randPlan = fillRemainingSlotsRandomly(this.heroOriginal13, partial);
          this.applyExplicitPlanToSlots(randPlan);
          this.showCenterToast('⏰ 理牌时间到！未填牌区已自动随机摆牌', '#FFD580');
          this.confirmAndStartShowdown(false);
          return;
        }
      }
    }

    // Update Surrender button state ONLY when state key changes (avoids 4x/sec WebGL text re-upload!)
    if (this.surrenderBtnContainer) {
      const someoneSurrendered = this.surrenderedSeatIndex !== null && this.surrenderedSeatIndex !== undefined;
      const canShowSurrender =
        this.phase === 'arranging' &&
        !this.isSpectator &&
        !this.hasSubmittedMp &&
        !this.hasSurrendered &&
        !this.pendingActionMp;

      const uiKey = !canShowSurrender ? 'hidden' : someoneSurrendered ? 'taken' : 'ready';
      if (this.lastSurrenderUiKey !== uiKey) {
        this.lastSurrenderUiKey = uiKey;
        this.surrenderBtnContainer.setVisible(canShowSurrender);
        if (canShowSurrender) {
          if (someoneSurrendered) {
            this.surrenderBtnLabel.setText('🏳️ 已有玩家投降');
            this.surrenderBtnBg.setAlpha(0.48);
          } else {
            this.surrenderBtnLabel.setText('🏳️  投降');
            this.surrenderBtnBg.setAlpha(1);
          }
        }
      }
    }
  }

  updateBaodaoBanner() {
    if (!this.baodaoBanner) return;
    if (this.phase !== 'arranging' || this.isSpectator || this.hasSubmittedMp || !this.detectedSpecial) {
      this.baodaoBanner.setVisible(false);
      this.specialBannerBtn?.setVisible(false);
      return;
    }
    const sp = this.detectedSpecial;
    const prefix = sp.isBaodao ? '📢 报到牌型' : '🐉 至尊特殊牌型';
    this.baodaoBannerTxt.setText(`${prefix}：【${sp.name}】(+${sp.water}水/家) · 点击一键报到`);
    this.baodaoBanner.setVisible(true);
    this.specialBannerBtn?.setVisible(false);
  }

  // ===========================================================================
  // TABLE PLAY ZONE & SEAT WIDGET CREATION
  // ===========================================================================
  createTablePlayZone() {
    // Generous 96px vertical row spacing -> ZERO vertical overlap between Head, Mid, and Tail cards!
    const rows = [
      { key: 'head', label: '头墩 (3张)', count: 3, y: 492 },
      { key: 'mid', label: '中墩 (5张)', count: 5, y: 588 },
      { key: 'tail', label: '尾墩 (5张)', count: 5, y: 684 }
    ];

    const slotW = 84;
    const slotH = 86;
    const slotGap = 8;
    const centerGridX = 958;

    const divGfx = this.add.graphics();
    divGfx.lineStyle(1, 0xc8ad68, 0.32);
    divGfx.lineBetween(530, 540, 1230, 540);
    divGfx.lineBetween(515, 636, 1235, 636);
    this.playZoneContainer.add(divGfx);

    rows.forEach((row) => {
      const labelX = row.key === 'head' ? 632 : row.key === 'mid' ? 620 : 612;
      const laurel = this.add
        .image(labelX, row.y, 'game_ui_atlas', 'badge_tier_laurel')
        .setScale(0.84)
        .setInteractive({ useHandCursor: true });
      const lbl = this.add
        .text(labelX, row.y, row.label, {
          fontFamily: '"PingFang SC", "Hiragino Sans GB", sans-serif',
          fontSize: '22px',
          fontStyle: '600',
          color: '#F3E5BE',
          shadow: { offsetX: 0, offsetY: 2, color: '#041E15', blur: 4, fill: true }
        })
        .setOrigin(0.5);

      // Clicking (pointerup without drag) the tier title label batch-places selected hand cards into empty slots!
      laurel.on('pointerup', () => {
        if (this.isDraggingCard) return;
        if (this.phase === 'arranging' && !(this.isMultiplayer && this.hasSubmittedMp)) {
          this.placeSelectedCardsIntoTier(row.key);
        }
      });

      this.playZoneContainer.add([laurel, lbl]);

      const totalW = row.count * slotW + (row.count - 1) * slotGap;
      const startX = centerGridX - totalW * 0.5 + slotW * 0.5;
      this.tierSlots[row.key] = [];

      for (let i = 0; i < row.count; i++) {
        const sx = startX + i * (slotW + slotGap);
        const slotImg = this.add
          .image(sx, row.y, 'game_ui_atlas', 'card_slot_box')
          .setDisplaySize(slotW, slotH)
          .setInteractive({ useHandCursor: true });

        // CRITICAL: Use `pointerup` (not `pointerdown`) so placing a card never triggers `pointerup` on the newly created placedSprite!
        slotImg.on('pointerup', () => {
          if (this.isDraggingCard) return;
          if (this.phase !== 'arranging' || (this.isMultiplayer && this.hasSubmittedMp)) return;
          // Only handle click on empty slotImg; occupied slots are handled by `placedSprite` directly!
          if (this.tierSlots[row.key][i].card) return;
          this.handleSlotClick(row.key, i);
        });

        this.playZoneContainer.add(slotImg);
        this.tierSlots[row.key].push({ x: sx, y: row.y, w: slotW, h: slotH, card: null, sprite: slotImg, placedSprite: null });
      }

      const badgeX = labelX - 148;
      const badgeSprite = this.add
        .image(badgeX, row.y, 'vfx_badges_atlas', 'rank_pair')
        .setScale(0.66)
        .setVisible(false);
      this.playZoneContainer.add(badgeSprite);
      this.tierBadgeSprites[row.key] = badgeSprite;
    });

    this.validationBanner = this.add
      .image(centerGridX, 426, 'game_ui_atlas', 'stamp_daoshui')
      .setScale(0.92)
      .setVisible(false);
    this.playZoneContainer.add(this.validationBanner);

    this.specialBannerBtn = this.add
      .image(centerGridX, 424, 'vfx_badges_atlas', 'special_santonghua')
      .setScale(0.86)
      .setVisible(false)
      .setInteractive({ useHandCursor: true });
    this.specialBannerBtn.on('pointerdown', () => {
      this.triggerBaodaoDeclaration();
    });
    this.playZoneContainer.add(this.specialBannerBtn);

    // Prominent interactive "📢 报到 / 特殊牌型" capsule banner above Head tier
    this.baodaoBanner = this.add.container(centerGridX - 20, 424).setDepth(76).setVisible(false);
    const bdW = 456;
    const bdH = 46;
    const bdGfx = this.add.graphics();
    bdGfx.fillStyle(0x4a120c, 0.95);
    bdGfx.fillRoundedRect(-bdW * 0.5, -bdH * 0.5, bdW, bdH, 23);
    bdGfx.lineStyle(2.2, 0xffd573, 0.98);
    bdGfx.strokeRoundedRect(-bdW * 0.5, -bdH * 0.5, bdW, bdH, 23);
    const bdHit = this.add
      .zone(0, 0, bdW, bdH)
      .setInteractive({ useHandCursor: true });
    this.baodaoBannerTxt = this.add
      .text(0, 0, '📢 报到牌型：【报到·三花】(+3水/家) · 点击一键报到', {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#FFE9A3'
      })
      .setOrigin(0.5);
    bdHit.on('pointerdown', () => this.triggerBaodaoDeclaration());
    this.baodaoBanner.add([bdGfx, this.baodaoBannerTxt, bdHit]);

    // Countdown label above play zone (scene-level depth so spectators see live countdown too!)
    this.countdownTxt = this.add
      .text(centerGridX + 265, 426, '⏳ 60s', {
        fontFamily: 'Georgia, "PingFang SC", sans-serif',
        fontSize: '21px',
        fontStyle: 'bold',
        color: '#FFE49E',
        stroke: '#092419',
        strokeThickness: 3
      })
      .setOrigin(0.5)
      .setDepth(70)
      .setVisible(false);

    // Keep the status and practice action within the height of the three rows.
    const tipX = 1252;
    const tipY = 455;
    const tipW = 312;
    const tipH = 266;
    const tipGfx = this.add.graphics();
    tipGfx.fillStyle(0x06281e, 0.91);
    tipGfx.fillRoundedRect(tipX, tipY, tipW, tipH, 12);
    tipGfx.lineStyle(1.5, 0xcab06a, 0.65);
    tipGfx.strokeRoundedRect(tipX, tipY, tipW, tipH, 12);
    tipGfx.lineStyle(1, 0xcab06a, 0.28);
    tipGfx.lineBetween(tipX + 18, tipY + 54, tipX + tipW - 18, tipY + 54);
    this.playZoneContainer.add(tipGfx);

    const style = { fontFamily: '"PingFang SC", sans-serif', fontSize: '23px', color: '#F8E5B8' };
    this.guideHeaderTxt = this.add.text(tipX + 20, tipY + 13, '', { ...style, fontStyle: 'bold' });
    this.playZoneContainer.add(this.guideHeaderTxt);
    this.tierProgress = {};
    rows.forEach(({ key }, index) => {
      const y = tipY + 79 + index * 41;
      const label = this.add.text(tipX + 20, y, ['头墩', '中墩', '尾墩'][index], style).setOrigin(0, 0.5);
      const value = this.add.text(tipX + tipW - 20, y, '', style).setOrigin(1, 0.5);
      this.tierProgress[key] = value;
      this.playZoneContainer.add([label, value]);
    });
    this.compareButton = this.add.container(tipX + tipW / 2, tipY + 222);
    const compareBg = this.add.graphics();
    compareBg.fillStyle(0x18624b).fillRoundedRect(-138, -30, 276, 60, 12);
    compareBg.lineStyle(1.5, 0x9bd2b2).strokeRoundedRect(-138, -30, 276, 60, 12);
    const caption = this.add.text(0, 0, '摆法对比  ›', { ...style, color: '#E2FFEB', fontStyle: 'bold' }).setOrigin(0.5);
    const hit = this.add.zone(0, 0, 276, 68).setInteractive({ useHandCursor: true });
    hit.on('pointerup', () => {
      if (this.isDraggingCard || this.isMultiplayer || this.phase !== 'arranging') return;
      this.practice?.open(window.__WEB_OVERLAY__);
    });
    this.compareButton.add([compareBg, caption, hit]);
    this.orderHint = this.add.text(tipX + tipW / 2, tipY + 222, '尾墩 ≥ 中墩 ≥ 头墩', style).setOrigin(0.5);
    this.playZoneContainer.add([this.compareButton, this.orderHint]);
  }

  rebuildOpponentDecks(visible = true, activePosList = null, includeBottomForSpectator = false) {
    Object.values(this.opponentDeckContainers).forEach((c) => c.destroy());
    this.opponentDeckContainers = {};
    if (!visible) return;

    const allowedSet = new Set(activePosList || this.activePosKeys || POS_KEYS);
    const is8SeatMode = this.maxPlayers > 4;
    const specs = is8SeatMode
      ? [
          { key: 'p8_1', cx: 1648, cy: 590, tilt: 0.05, scale: 0.175 },
          { key: 'p8_2', cx: 1618, cy: 344, tilt: 0.04, scale: 0.175 },
          { key: 'p8_3', cx: 1345, cy: 208, tilt: 0.02, scale: 0.175 },
          { key: 'p8_4', cx: 945, cy: 202, tilt: 0, scale: 0.175 },
          { key: 'p8_5', cx: 545, cy: 208, tilt: -0.02, scale: 0.175 },
          { key: 'p8_6', cx: 305, cy: 392, tilt: -0.04, scale: 0.175 },
          { key: 'p8_7', cx: 395, cy: 608, tilt: -0.05, scale: 0.175 },
          ...(includeBottomForSpectator ? [{ key: 'bottom', cx: 960, cy: 615, tilt: 0, scale: 0.21 }] : [])
        ]
      : [
          { key: 'top', cx: 960, cy: 214, tilt: 0, scale: 0.235 },
          { key: 'left', cx: 442, cy: 376, tilt: -0.04, scale: 0.235 },
          { key: 'right', cx: 1478, cy: 376, tilt: 0.04, scale: 0.235 },
          ...(includeBottomForSpectator ? [{ key: 'bottom', cx: 960, cy: 615, tilt: 0, scale: 0.235 }] : [])
        ];

    specs.forEach(({ key, cx, cy, tilt, scale }) => {
      if (!allowedSet.has(key)) return;
      const cont = this.add.container(0, 0).setDepth(31);
      const factor = scale / 0.235;
      const tiers = [
        { count: 3, dy: -38 * factor, spreadX: 26 * factor, angleSpan: 0.11 },
        { count: 5, dy: -11 * factor, spreadX: 28 * factor, angleSpan: 0.19 },
        { count: 5, dy: 19 * factor, spreadX: 31 * factor, angleSpan: 0.24 }
      ];
      tiers.forEach((t) => {
        for (let i = 0; i < t.count; i++) {
          const norm = t.count > 1 ? i / (t.count - 1) - 0.5 : 0;
          const x = cx + norm * t.spreadX * (t.count - 1);
          const y = cy + t.dy + Math.abs(norm) * 7;
          const sh = this.add
            .rectangle(x + 3, y + 4, 240 * scale, 336 * scale, 0x000000, 0.35)
            .setRotation(tilt + norm * t.angleSpan);
          const card = this.add
            .image(x, y, 'cards_atlas', this.cardBackFrame)
            .setScale(scale)
            .setRotation(tilt + norm * t.angleSpan);
          cont.add([sh, card]);
        }
      });
      this.opponentDeckContainers[key] = cont;
    });
  }

  setCardBackSkin(frameName) {
    this.cardBackFrame = frameName;
    if (this.phase === 'arranging') {
      this.rebuildOpponentDecks(true);
    }
  }

  createSeatWidget({
    posKey,
    legacyId,
    defaultAvatar,
    defaultName,
    defaultScore,
    avatarX,
    avatarY,
    pillSide,
    isHost,
    mood,
    stampOffset,
    showdownOrigin,
    compact = false
  }) {
    const depth = 40;
    const avatarScale = compact ? 0.56 : 0.68;
    const container = this.add.container(0, 0).setDepth(depth);

    const halo = this.add
      .image(avatarX, avatarY, 'game_ui_atlas', 'avatar_active_halo')
      .setScale(avatarScale)
      .setVisible(false);
    container.add(halo);

    const pillGfx = this.add.graphics();
    let nameTxt;
    let scoreTxt;

    if (pillSide === 'right') {
      const px = avatarX + (compact ? 22 : 28);
      const py = avatarY - (compact ? 28 : 33);
      const pw = compact ? 168 : 188;
      const ph = compact ? 56 : 66;
      pillGfx.fillStyle(0x160d08, 0.84);
      pillGfx.fillRoundedRect(px, py, pw, ph, 12);
      pillGfx.lineStyle(1.2, 0xc89f58, 0.68);
      pillGfx.strokeRoundedRect(px, py, pw, ph, 12);
      container.add(pillGfx);

      nameTxt = this.add.text(px + (compact ? 38 : 44), py + (compact ? 7 : 9), defaultName, {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: compact ? '15px' : '18px',
        fontStyle: '600',
        color: '#F8ECD4'
      });
      const chipIcon = this.add.image(px + (compact ? 46 : 54), py + (compact ? 39 : 45), 'game_ui_atlas', 'icon_chip_coin').setScale(compact ? 0.46 : 0.54);
      scoreTxt = this.add.text(px + (compact ? 62 : 72), py + (compact ? 28 : 33), defaultScore.toLocaleString(), {
        fontFamily: 'Georgia, "PingFang SC", sans-serif',
        fontSize: compact ? '17px' : '20px',
        fontStyle: 'bold',
        color: '#FFE6B3'
      });
      container.add([nameTxt, chipIcon, scoreTxt]);
    } else {
      const px = avatarX - (compact ? 52 : 58);
      const py = avatarY + (compact ? 42 : 52);
      const pw = compact ? 116 : 132;
      pillGfx.fillStyle(0x1b1009, 0.88);
      pillGfx.fillRoundedRect(px, py, pw, compact ? 28 : 34, 14);
      pillGfx.lineStyle(1.4, 0xd4aa5e, 0.82);
      pillGfx.strokeRoundedRect(px, py, pw, compact ? 28 : 34, 14);

      pillGfx.fillStyle(0x140b06, 0.84);
      pillGfx.fillRoundedRect(px - 6, py + (compact ? 32 : 40), pw + 12, compact ? 30 : 36, 14);
      pillGfx.lineStyle(1, 0x9c783e, 0.55);
      pillGfx.strokeRoundedRect(px - 6, py + (compact ? 32 : 40), pw + 12, compact ? 30 : 36, 14);
      container.add(pillGfx);

      nameTxt = this.add
        .text(avatarX + 4, py + (compact ? 14 : 17), defaultName, {
          fontFamily: '"PingFang SC", sans-serif',
          fontSize: compact ? '15px' : '18px',
          fontStyle: '600',
          color: '#FFF2D6'
        })
        .setOrigin(0.5);
      const chipIcon = this.add.image(px + 14, py + (compact ? 47 : 58), 'game_ui_atlas', 'icon_chip_coin').setScale(compact ? 0.48 : 0.58);
      scoreTxt = this.add.text(px + 30, py + (compact ? 37 : 46), defaultScore.toLocaleString(), {
        fontFamily: 'Georgia, "PingFang SC", sans-serif',
        fontSize: compact ? '17px' : '20px',
        fontStyle: 'bold',
        color: '#FFE8B8'
      });
      container.add([nameTxt, chipIcon, scoreTxt]);
    }

    const avatar = this.add
      .image(avatarX, avatarY, 'game_ui_atlas', `avatar_${defaultAvatar}_${mood}`)
      .setScale(avatarScale)
      .setInteractive({ useHandCursor: true });
    container.add(avatar);

    const crown = this.add
      .image(avatarX - 30, avatarY - 50, 'game_ui_atlas', 'icon_crown')
      .setScale(0.56)
      .setRotation(-0.22)
      .setVisible(Boolean(isHost));
    container.add(crown);

    const stamp = this.add
      .image(avatarX + stampOffset.x, avatarY + stampOffset.y, 'game_ui_atlas', 'stamp_ready')
      .setScale(0.72)
      .setVisible(false);
    container.add(stamp);

    // Forced 7-day negative curse title floating directly above the player's avatar frame!
    const curseY = Math.max(20, avatarY - (compact ? 50 : 60));
    const curseContainer = this.add.container(avatarX, curseY).setVisible(false);
    const curseBg = this.add.graphics();
    const curseTxt = this.add
      .text(0, 0, '', {
        fontFamily: '"PingFang SC", "Apple Color Emoji", sans-serif',
        fontSize: compact ? '13px' : '15px',
        fontStyle: 'bold',
        color: '#FFE3EC'
      })
      .setOrigin(0.5);
    curseContainer.add([curseBg, curseTxt]);
    container.add(curseContainer);

    const widget = {
      posKey,
      avatarId: defaultAvatar,
      name: defaultName,
      coins: defaultScore,
      mood,
      curseTitle: null,
      container,
      avatar,
      crown,
      halo,
      stamp,
      curseContainer,
      nameTxt,
      scoreTxt,
      avatarX,
      avatarY,
      showdownOrigin,
      setMood: (m) => {
        widget.mood = m;
        avatar.setFrame(`avatar_${widget.avatarId}_${m}`);
      },
      setName: (n) => {
        widget.name = n;
        nameTxt.setText(n.length > 8 ? `${n.slice(0, 7)}…` : n);
      },
      setHost: (flag) => crown.setVisible(Boolean(flag)),
      setCurseTitle: (ct) => {
        const active = ct && ct.title && (!ct.expiresAt || ct.expiresAt > Date.now()) ? ct : null;
        widget.curseTitle = active;
        if (!active) {
          curseContainer.setVisible(false);
          stamp.setPosition(avatarX + stampOffset.x, avatarY + stampOffset.y);
          return;
        }
        const label = `${active.badge || '☠️'} ${active.title}`;
        curseTxt.setText(label);
        const w = Math.max(compact ? 86 : 102, Math.ceil(curseTxt.width) + (compact ? 18 : 22));
        const h = compact ? 24 : 28;
        const borderHex = active.rarity === 'mythic' ? 0xff7088 : active.rarity === 'legendary' ? 0xffb85c : 0xd88cff;
        curseBg.clear();
        curseBg.fillStyle(0x3a0c2a, 0.94);
        curseBg.fillRoundedRect(-w / 2, -h / 2, w, h, h / 2);
        curseBg.lineStyle(1.8, borderHex, 0.95);
        curseBg.strokeRoundedRect(-w / 2, -h / 2, w, h, h / 2);
        curseContainer.setVisible(true);
        // Keep ready stamp clear above the curse banner for bottom-pill avatars
        if (stampOffset.y < -40) {
          stamp.setPosition(avatarX + stampOffset.x, avatarY + stampOffset.y - 30);
        } else {
          stamp.setPosition(avatarX + stampOffset.x, avatarY + stampOffset.y);
        }
      },
      setIdentity: (avatarId, nickname, coins) => {
        widget.avatarId = avatarId || 'hero';
        widget.setName(nickname);
        widget.updateScore(coins);
        avatar.setFrame(`avatar_${widget.avatarId}_${widget.mood || 'normal'}`);
      },
      setStamp: (frameName) => {
        if (!frameName) stamp.setVisible(false);
        else stamp.setFrame(frameName).setVisible(true);
      },
      updateScore: (newVal) => {
        widget.coins = newVal;
        scoreTxt.setText(Number(newVal || 0).toLocaleString());
      }
    };

    const moods = ['normal', 'thinking', 'happy', 'surprised'];
    avatar.on('pointerdown', () => {
      soundFX.playCardClick();
      const idx = (moods.indexOf(widget.mood) + 1) % moods.length;
      const nextMood = moods[idx];
      widget.setMood(nextMood);
      this.showCharacterBustToast(widget.avatarId, widget.name, nextMood, avatarX, avatarY);
      if (this.isMultiplayer && posKey === 'bottom') {
        wsClient.send('ROOM_CHAT', { text: '', emote: nextMood });
      }
    });

    this.seatWidgets[posKey] = widget;
    this.characterWidgets[legacyId] = widget;
  }

  showCharacterBustToast(avatarId, name, mood, x, y) {
    if (this.activeBustPreview) this.activeBustPreview.destroy();
    const labels = { normal: '从容微笑', thinking: '思索理牌', happy: '喜笑颜开', surprised: '微怔惜败' };
    const px = Phaser.Math.Clamp(x + 120, 260, 1660);
    const py = Phaser.Math.Clamp(y + 190, 290, 820);

    const box = this.add.container(px, py).setDepth(95);
    const bg = this.add.graphics();
    bg.fillStyle(0x160d08, 0.94);
    bg.fillRoundedRect(-115, -210, 230, 250, 16);
    bg.lineStyle(2, 0xe5ba6c, 0.92);
    bg.strokeRoundedRect(-115, -210, 230, 250, 16);

    const portrait = this.add
      .image(0, 8, `char_${avatarId}`, `${avatarId}_${mood}`)
      .setOrigin(0.5, 1.0)
      .setScale(0.42);
    const caption = this.add
      .text(0, 20, `${name} · ${labels[mood]}`, {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: '17px',
        color: '#FFE5AC'
      })
      .setOrigin(0.5);

    box.add([bg, portrait, caption]);
    this.activeBustPreview = box;
    this.time.delayedCall(2200, () => {
      if (this.activeBustPreview === box) {
        box.destroy();
        this.activeBustPreview = null;
      }
    });
  }

  endPractice() {
    this.practice?.destroy();
    this.practice = null;
  }

  clearHandAndSlots() {
    this.endPractice();
    // Safely clear any active Phaser pointer drag state BEFORE destroying sprites!
    // Otherwise mid-drag phase transitions (e.g. opponent surrender ending round) leave `isDraggingCard = true` forever!
    this.isDraggingCard = false;
    this.clearDropSlotHighlights?.();
    try {
      const ptr = this.input?.activePointer;
      if (ptr && this.input?.getDragState?.(ptr) > 0) {
        this.input.setDragState(ptr, 0);
      }
    } catch {
      // safe ignore
    }

    this.handCards.forEach((c) => {
      c.shadow.destroy();
      c.sprite.destroy();
      if (c.glow) c.glow.destroy();
    });
    this.handCards = [];
    if (this.dragHintGroup) {
      this.dragHintGroup.destroy();
      this.dragHintGroup = null;
    }
    Object.values(this.tierSlots).forEach((slots) => {
      slots.forEach((s) => {
        if (s.placedSprite) {
          s.placedSprite.destroy();
          s.placedSprite = null;
        }
        s.card = null;
        s.sprite.setFrame('card_slot_box').setTint(0xffffff).setDisplaySize(s.w, s.h);
      });
    });
    Object.values(this.tierBadgeSprites).forEach((b) => b.setVisible(false));
    this.validationBanner?.setVisible(false);
  }

  // ===========================================================================
  // OFFLINE SINGLE-PLAYER ROUND INITIALIZATION
  // ===========================================================================
  startNewRound(isInitialShowcase = false) {
    this.phase = 'arranging';
    this.clearPendingActionMp();
    this.isDraggingCard = false;
    this.handCollapsed = false;
    this.hideSurrenderFoldBanner();
    this.hasSubmittedMp = false;
    this.hasSurrendered = false;
    this.deadlineTs = isInitialShowcase ? 0 : Date.now() + 300000;
    this.surrenderDeadlineTs = isInitialShowcase ? 0 : Date.now() + 10000;
    this.surrenderedSeatIndex = null;
    this.activePosKeys = [...POS_KEYS];

    if (this.winnerBurstSprite) {
      this.winnerBurstSprite.destroy();
      this.winnerBurstSprite = null;
    }
    this.showdownLayer.removeAll(true);
    this.vfxLayer.removeAll(true);
    this.heroOriginal13 = [];
    this.currentHandData = [];
    this.clearHandAndSlots();
    this.practice = new PracticeComparison(this);
    this.copyRoomIcon.setVisible(false);
    this.leaveTableLabel.setText('返回首页');
    this.playZoneContainer.setVisible(true);

    let hands;
    if (isInitialShowcase) {
      const heroFixed = [
        { id: 'init_1', suit: 'spade', rank: 'A', val: 14 },
        { id: 'init_2', suit: 'heart', rank: 'A', val: 14 },
        { id: 'init_3', suit: 'spade', rank: 'K', val: 13 },
        { id: 'init_4', suit: 'heart', rank: 'K', val: 13 },
        { id: 'init_5', suit: 'club', rank: 'Q', val: 12 },
        { id: 'init_6', suit: 'heart', rank: 'Q', val: 12 },
        { id: 'init_7', suit: 'spade', rank: 'J', val: 11 },
        { id: 'init_8', suit: 'diamond', rank: 'J', val: 11 },
        { id: 'init_9', suit: 'spade', rank: '10', val: 10, selected: true },
        { id: 'init_10', suit: 'club', rank: '9', val: 9 },
        { id: 'init_11', suit: 'diamond', rank: '8', val: 8 },
        { id: 'init_12', suit: 'heart', rank: '5', val: 5 },
        { id: 'init_13', suit: 'club', rank: '3', val: 3 }
      ];
      const usedSet = new Set(heroFixed.map((c) => `${c.suit}_${c.rank}`));
      const full = dealFourHands();
      const pool = [...full.hero, ...full.sanfang, ...full.ajie, ...full.laolin].filter(
        (c) => !usedSet.has(`${c.suit}_${c.rank}`)
      );
      hands = {
        bottom: heroFixed,
        left: sortCardsDesc(pool.slice(0, 13)),
        top: sortCardsDesc(pool.slice(13, 26)),
        right: sortCardsDesc(pool.slice(26, 39))
      };
    } else {
      const d = dealFourHands();
      hands = { bottom: d.hero, left: d.sanfang, top: d.ajie, right: d.laolin };
      soundFX.playDealCascade(7);
    }

    // Restore default offline identities
    this.seatWidgets.top.setIdentity('ajie', '榕城阿杰', this.scores.ajie);
    this.seatWidgets.top.setHost(true);
    this.seatWidgets.left.setIdentity('sanfang', '三坊七巷', this.scores.sanfang);
    this.seatWidgets.left.setHost(false);
    this.seatWidgets.right.setIdentity('laolin', '马尾老林', this.scores.laolin);
    this.seatWidgets.right.setHost(false);
    this.seatWidgets.bottom.setIdentity('hero', '我', this.scores.hero);
    this.seatWidgets.bottom.setHost(false);
    this.syncOfflineHeroCurseTitle();
    ['top', 'left', 'right'].forEach((pk) => this.seatWidgets[pk]?.setCurseTitle?.(null));
    POS_KEYS.forEach((pk) => this.seatWidgets[pk].container.setVisible(true).setAlpha(1));

    this.roundText?.setText(`局数：第 ${this.roundCurrent}/${this.roundTotal} 局`);
    this.confirmBtnLabel?.setText('✔  确认摆牌');

    this.aiPlans = {};
    for (const pk of ['left', 'top', 'right']) {
      this.aiPlans[pk] = findBestArrangements(hands[pk])[0];
    }

    this.heroOriginal13 = [...hands.bottom];
    this.smartPlans = findBestArrangements(this.heroOriginal13);
    this.smartPlanIdx = 0;
    this.detectedSpecial = this.smartPlans[0]?.special || null;
    this.updateBaodaoBanner();
    this.updateCountdownDisplay();

    this.rebuildOpponentDecks(true);

    if (isInitialShowcase) {
      this.seatWidgets.top.setMood('normal');
      this.seatWidgets.left.setMood('normal');
      this.seatWidgets.right.setMood('thinking');
      POS_KEYS.forEach((pk) => {
        this.seatWidgets[pk].setStamp(null);
        this.seatWidgets[pk].halo.setVisible(false);
      });
    } else {
      ['top', 'left', 'right'].forEach((pk, idx) => {
        const w = this.seatWidgets[pk];
        w.setMood('thinking');
        w.setStamp('stamp_thinking');
        w.halo.setVisible(false);
        this.time.delayedCall(650 + idx * 450, () => {
          if (!this.isMultiplayer && this.phase === 'arranging') {
            w.setMood('normal');
            w.setStamp('stamp_ready');
          }
        });
      });
    }

    this.currentHandData = [...hands.bottom];
    this.renderPlayerHand(this.currentHandData, isInitialShowcase);
  }

  // ===========================================================================
  // HAND ROW & 3-TIER SLOT PLACEMENT (CRISP FLAT SPREAD, MULTI-SELECT, ZERO OVERLAP!)
  // ===========================================================================
  renderPlayerHand(cardsData, showTutorialArrow = false) {
    this.handCards.forEach((c) => {
      c.shadow.destroy();
      c.sprite.destroy();
      if (c.glow) c.glow.destroy();
    });
    this.handCards = [];
    if (this.dragHintGroup) {
      this.dragHintGroup.destroy();
      this.dragHintGroup = null;
    }

    const total = cardsData.length;
    const centerX = 995;
    const baseY = 862;
    // Wide 106px horizontal stride + upright 0-rotation alignment so EVERY card's large rank & suit is 100% unobstructed!
    const spacingX = total > 10 ? 105 : 114;
    const cardScale = 0.65;

    cardsData.forEach((card, i) => {
      const norm = total > 1 ? i - (total - 1) * 0.5 : 0;
      const isSelected = Boolean(card.selected);
      const x = centerX + norm * spacingX;
      const y = baseY - (isSelected ? 28 : 0);
      const rot = 0;
      const depth = 60 + i * 0.2;

      const shadow = this.add
        .rectangle(x + 5, y + 6, 240 * cardScale, 336 * cardScale, 0x000000, 0.42)
        .setOrigin(0.5, 0.5)
        .setDepth(depth - 0.08);

      let glow = null;
      if (isSelected) {
        glow = this.add
          .image(x, y, 'game_ui_atlas', 'vfx_card_glow')
          .setOrigin(0.5, 0.5)
          .setDisplaySize(240 * cardScale + 26, 336 * cardScale + 26)
          .setBlendMode(Phaser.BlendModes.ADD)
          .setDepth(depth + 0.08);
      }

      const sprite = this.add
        .image(x, y, 'cards_atlas', `card_${card.suit}_${card.rank}`)
        .setOrigin(0.5, 0.5)
        .setScale(cardScale)
        .setDepth(depth)
        .setInteractive({ draggable: true, useHandCursor: true });

      sprite.__cardRef = card;
      sprite.__shadow = shadow;
      sprite.__glow = glow;
      sprite.__fromSlot = null;
      sprite.__wasDragged = false;
      sprite.__homeX = x;
      sprite.__homeY = y;

      this.handCards.push({ data: card, sprite, shadow, glow, homeX: x, homeY: y, homeRot: rot, depth });

      // Mark start of press; DO NOT destroy sprite on pointerdown so BOTH tap-to-select AND drag work seamlessly!
      sprite.on('pointerdown', () => {
        sprite.__wasDragged = false;
      });

      // Toggle selection on tap/click (`!sprite.__wasDragged`)
      sprite.on('pointerup', () => {
        if (sprite.__wasDragged) return;
        if (this.phase !== 'arranging' || (this.isMultiplayer && this.hasSubmittedMp)) return;
        soundFX.playCardClick();
        card.selected = !card.selected;
        this.renderPlayerHand(cardsData, false);
      });

      if (isSelected && showTutorialArrow) {
        this.dragHintGroup = this.add.container(0, 0).setDepth(82);
        const arrow = this.add.image(x - 42, y - 134, 'game_ui_atlas', 'vfx_drag_arrow').setScale(0.76);
        const handCursor = this.add.image(x + 16, y + 48, 'game_ui_atlas', 'vfx_hand_cursor').setScale(0.78);
        this.dragHintGroup.add([arrow, handCursor]);
        this.tweens.add({
          targets: handCursor,
          y: y + 38,
          x: x + 10,
          duration: 900,
          yoyo: true,
          repeat: -1,
          ease: 'Sine.easeInOut'
        });
      }
    });

    this.currentHandData = cardsData;
    this.refreshTierEvaluationUI();
  }

  setupDragAndKeyboard() {
    // 18px threshold prevents accidental slot/card nudges while clicking!
    this.input.dragDistanceThreshold = 18;

    // Global pointerup / gameout safety net: guarantees `isDraggingCard` never stays stuck if drag is interrupted!
    const releaseDragGuard = () => {
      if (this.isDraggingCard) {
        this.time.delayedCall(35, () => {
          if (!this.input?.activePointer?.isDown) {
            this.isDraggingCard = false;
            this.clearDropSlotHighlights();
          }
        });
      }
    };
    this.input.on('pointerup', releaseDragGuard);
    this.input.on('pointerupoutside', releaseDragGuard);
    this.input.on('gameout', releaseDragGuard);

    this.input.on('dragstart', (pointer, gameObject) => {
      if (
        this.phase !== 'arranging' ||
        !gameObject.__cardRef ||
        (this.isMultiplayer && (this.hasSubmittedMp || this.pendingActionMp))
      ) {
        return;
      }
      this.isDraggingCard = true;
      gameObject.__wasDragged = true;
      gameObject.__dragStartPx = pointer.x;
      gameObject.__dragStartPy = pointer.y;
      if (this.dragHintGroup) {
        this.dragHintGroup.destroy();
        this.dragHintGroup = null;
      }
      if (gameObject.__fromSlot) {
        this.playZoneContainer.bringToTop(gameObject);
        gameObject.setDisplaySize(72, 74).setPosition(pointer.x, pointer.y);
      } else {
        gameObject.setDepth(96).setRotation(0);
        gameObject.__shadow?.setVisible(false);
        gameObject.__glow?.setVisible(false);
      }
    });

    this.input.on('drag', (pointer, gameObject) => {
      if (this.phase !== 'arranging' || !gameObject.__cardRef || (this.isMultiplayer && this.hasSubmittedMp)) return;
      const px = pointer.x;
      const py = pointer.y;
      const card = gameObject.__cardRef;

      if (gameObject.__fromSlot) {
        // Shrink placed slot card slightly (`72x74`) centered directly under cursor so it never overlaps neighbors!
        gameObject.setPosition(px, py).setDisplaySize(72, 74);
      } else if (py < 765) {
        // Entering table play zone: shrink & morph into compact `slot_card_*` (`74x76`) centered right on cursor!
        if (!gameObject.__shrunkForSlot) {
          gameObject.__shrunkForSlot = true;
          gameObject.setTexture('cards_atlas', `slot_card_${card.suit}_${card.rank}`);
        }
        gameObject.setDisplaySize(74, 76).setPosition(px, py);
      } else {
        // Down in the bottom hand zone: show standard hand card scaled slightly compact (`0.58`)
        if (gameObject.__shrunkForSlot) {
          gameObject.__shrunkForSlot = false;
          gameObject.setTexture('cards_atlas', `card_${card.suit}_${card.rank}`);
        }
        gameObject.setScale(0.58).setPosition(px, py);
      }

      this.highlightHoveredDropSlot(px, py);
    });

    this.input.on('dragend', (pointer, gameObject) => {
      if (this.phase !== 'arranging' || !gameObject.__cardRef || (this.isMultiplayer && this.hasSubmittedMp)) {
        this.isDraggingCard = false;
        return;
      }
      this.clearDropSlotHighlights();
      this.time.delayedCall(25, () => {
        this.isDraggingCard = false;
      });

      const px = pointer.x;
      const py = pointer.y;
      const hit = this.findNearestSlot(px, py);
      const fromSlot = gameObject.__fromSlot;

      if (fromSlot) {
        const orig = this.tierSlots[fromSlot.tierKey][fromSlot.slotIdx];
        const slotMoveDist = Math.hypot(px - orig.x, py - orig.y);
        // Require intentional >=34px movement from original slot center to prevent accidental neighbor swaps!
        if (slotMoveDist >= 34 && hit && (hit.tierKey !== fromSlot.tierKey || hit.slotIdx !== fromSlot.slotIdx)) {
          this.swapOrMoveSlotCard(fromSlot.tierKey, fromSlot.slotIdx, hit.tierKey, hit.slotIdx);
        } else if (py >= 755) {
          // Dragged clearly down into the hand area -> return card to hand!
          this.returnSlotCardToHand(fromSlot.tierKey, fromSlot.slotIdx);
        } else {
          // Snap cleanly back to original slot
          gameObject.setPosition(orig.x, orig.y).setDisplaySize(orig.w - 2, orig.h - 2);
        }
        return;
      }

      // Dragged a card from the bottom Hand row!
      const pointerMoveDist = Math.hypot(
        px - (gameObject.__dragStartPx ?? gameObject.__homeX ?? px),
        py - (gameObject.__dragStartPy ?? gameObject.__homeY ?? py)
      );
      if (hit) {
        this.placeSpecificCardIntoSlot(gameObject.__cardRef, hit.tierKey, hit.slotIdx);
      } else if (pointerMoveDist < 28) {
        // Slight finger/mouse wiggle without hitting a slot -> treat as tap-select toggle!
        soundFX.playCardClick();
        gameObject.__cardRef.selected = !gameObject.__cardRef.selected;
        this.renderPlayerHand(this.currentHandData, false);
      } else if (py >= 745 && this.currentHandData.length >= 2) {
        // Reorder card horizontally inside the player's hand!
        const card = gameObject.__cardRef;
        const oldIdx = this.currentHandData.findIndex((c) => c.id === card.id);
        if (oldIdx >= 0) {
          const total = this.currentHandData.length;
          const spacingX = total > 10 ? 105 : 114;
          const startX = 995 - (total - 1) * 0.5 * spacingX;
          const targetIdx = Phaser.Math.Clamp(Math.round((px - startX) / spacingX), 0, total - 1);
          if (targetIdx !== oldIdx) {
            soundFX.playCardClick();
            const [moved] = this.currentHandData.splice(oldIdx, 1);
            this.currentHandData.splice(targetIdx, 0, moved);
          }
        }
        this.renderPlayerHand(this.currentHandData, false);
      } else {
        this.renderPlayerHand(this.currentHandData, false);
      }
    });

    this.input.keyboard?.on('keydown', (e) => {
      if (
        window.__WEB_OVERLAY__?.isOpen() ||
        document.getElementById('auth-screen')?.classList.contains('active') ||
        document.getElementById('lobby-screen')?.classList.contains('active') ||
        document.activeElement?.tagName === 'INPUT' ||
        document.activeElement?.tagName === 'TEXTAREA'
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (this.phase === 'arranging' && !(this.isMultiplayer && this.hasSubmittedMp)) this.cycleSmartArrangement();
      } else if (e.code === 'Enter') {
        if (this.phase === 'arranging') this.confirmAndStartShowdown(false);
        else if (this.phase === 'settled') this.advanceToNextRound();
      } else if (e.key === 'r' || e.key === 'R') {
        if (this.phase === 'arranging' && !(this.isMultiplayer && this.hasSubmittedMp)) this.resetAllCards();
      } else if (e.key === 'g' || e.key === 'G') {
        window.__WEB_OVERLAY__?.openAssetGalleryModal();
      }
    });
  }

  /**
   * Precise non-bleeding slot hit-test around cursor `(x, y)`:
   *   - Each slot is `84x86` spaced `92px` horizontally and `96px` vertically (`y = 492, 588, 684`).
   *   - Using `|dx| <= 45 && |dy| <= 44` covers 100% of every slot while leaving an `8px` vertical buffer
   *     between rows so dragging NEVER slips into an adjacent tier!
   */
  findNearestSlot(x, y) {
    let best = null;
    let bestDist = Infinity;
    for (const [tierKey, slots] of Object.entries(this.tierSlots)) {
      slots.forEach((s, idx) => {
        const dx = Math.abs(x - s.x);
        const dy = Math.abs(y - s.y);
        if (dx <= 45 && dy <= 44) {
          const d = Math.hypot(dx, dy);
          if (d < bestDist) {
            bestDist = d;
            best = { tierKey, slotIdx: idx };
          }
        }
      });
    }
    if (best) return best;

    // Also allow dropping directly onto the left tier title badge (`头墩/中墩/底墩`, x in 520..750) if that tier has an empty slot!
    const bandRows = [
      { tierKey: 'head', y: 492 },
      { tierKey: 'mid', y: 588 },
      { tierKey: 'tail', y: 684 }
    ];
    if (x >= 520 && x <= 755) {
      for (const row of bandRows) {
        if (Math.abs(y - row.y) <= 38) {
          const emptyIdx = this.tierSlots[row.tierKey].findIndex((s) => s.card === null);
          if (emptyIdx >= 0) return { tierKey: row.tierKey, slotIdx: emptyIdx };
        }
      }
    }
    return null;
  }

  highlightHoveredDropSlot(x, y) {
    const hit = this.findNearestSlot(x, y);
    for (const [tierKey, slots] of Object.entries(this.tierSlots)) {
      slots.forEach((s, idx) => {
        const isTarget = hit && hit.tierKey === tierKey && hit.slotIdx === idx;
        s.sprite.setTint(isTarget ? 0xffe994 : 0xffffff);
        s.sprite.setDisplaySize(isTarget ? s.w + 6 : s.w, isTarget ? s.h + 6 : s.h);
      });
    }
  }

  clearDropSlotHighlights() {
    Object.values(this.tierSlots).forEach((slots) => {
      slots.forEach((s) => {
        s.sprite.setTint(0xffffff).setDisplaySize(s.w, s.h);
      });
    });
  }

  bindPlacedSlotSprite(slot, tierKey, slotIdx, card) {
    const tierDepth = { head: 26, mid: 27, tail: 28 }[tierKey] || 27;
    if (slot.placedSprite) slot.placedSprite.destroy();
    const sp = this.add
      .image(slot.x, slot.y, 'cards_atlas', `slot_card_${card.suit}_${card.rank}`)
      .setDisplaySize(slot.w - 2, slot.h - 2)
      .setDepth(tierDepth)
      .setInteractive({ draggable: true, useHandCursor: true });

    sp.__cardRef = card;
    sp.__fromSlot = { tierKey, slotIdx };
    sp.__wasDragged = false;
    sp.__pressedDown = false;

    sp.on('pointerdown', () => {
      sp.__pressedDown = true;
      sp.__wasDragged = false;
    });
    sp.on('pointerup', () => {
      const validClick = sp.__pressedDown && !sp.__wasDragged && !this.isDraggingCard;
      sp.__pressedDown = false;
      if (!validClick) return;
      if (this.phase !== 'arranging' || (this.isMultiplayer && this.hasSubmittedMp)) return;
      this.handleSlotClick(tierKey, slotIdx);
    });

    slot.placedSprite = sp;
    this.playZoneContainer.add(sp);
  }

  returnSlotCardToHand(tierKey, slotIdx) {
    const slot = this.tierSlots[tierKey][slotIdx];
    if (!slot || !slot.card) return;
    soundFX.playCardClick();
    const removed = slot.card;
    slot.card = null;
    slot.placedSprite?.destroy();
    slot.placedSprite = null;
    removed.selected = false;
    this.currentHandData.push(removed);
    this.renderPlayerHand(this.currentHandData, false);
  }

  swapOrMoveSlotCard(fromTier, fromIdx, toTier, toIdx) {
    const src = this.tierSlots[fromTier][fromIdx];
    const dst = this.tierSlots[toTier][toIdx];
    if (!src || !src.card || !dst) return;
    soundFX.playCardPlace();

    const cardA = src.card;
    const cardB = dst.card;

    src.placedSprite?.destroy();
    src.placedSprite = null;
    dst.placedSprite?.destroy();
    dst.placedSprite = null;

    dst.card = cardA;
    this.bindPlacedSlotSprite(dst, toTier, toIdx, cardA);

    src.card = cardB || null;
    if (cardB) {
      this.bindPlacedSlotSprite(src, fromTier, fromIdx, cardB);
    }

    this.refreshTierEvaluationUI();
  }

  placeSelectedCardsIntoTier(tierKey) {
    const selected = this.currentHandData.filter((c) => c.selected);
    const emptySlots = this.tierSlots[tierKey]
      .map((s, idx) => (s.card === null ? idx : -1))
      .filter((idx) => idx >= 0);

    if (emptySlots.length === 0) return false;
    const toPlace = selected.length > 0 ? selected.slice(0, emptySlots.length) : this.currentHandData.slice(0, 1);
    if (toPlace.length === 0) return false;

    toPlace.forEach((card, k) => {
      this.placeSpecificCardIntoSlot(card, tierKey, emptySlots[k], k === toPlace.length - 1);
    });
    return true;
  }

  handleSlotClick(tierKey, slotIdx) {
    if (this.isMultiplayer && this.hasSubmittedMp) return;
    const slot = this.tierSlots[tierKey][slotIdx];
    const selectedCards = this.currentHandData.filter((c) => c.selected);

    // Multi-card batch placement when 2+ cards are selected and user taps an empty slot of that tier!
    if (!slot.card && selectedCards.length > 1) {
      this.placeSelectedCardsIntoTier(tierKey);
      return;
    }

    if (slot.card && selectedCards.length === 0) {
      soundFX.playCardClick();
      const returned = slot.card;
      returned.selected = false;
      slot.card = null;
      slot.placedSprite?.destroy();
      slot.placedSprite = null;
      this.currentHandData.push(returned);
      this.currentHandData = this.sortBySuit ? sortCardsBySuit(this.currentHandData) : sortCardsDesc(this.currentHandData);
      this.renderPlayerHand(this.currentHandData, false);
      return;
    }

    if (this.currentHandData.length > 0) {
      const cardToPlace = selectedCards.length > 0 ? selectedCards[0] : this.currentHandData[0];
      this.placeSpecificCardIntoSlot(cardToPlace, tierKey, slotIdx, true);
    }
  }

  placeSpecificCardIntoSlot(card, tierKey, slotIdx, shouldRender = true) {
    const idxInHand = this.currentHandData.findIndex((c) => c.id === card.id);
    if (idxInHand >= 0) this.currentHandData.splice(idxInHand, 1);

    const slot = this.tierSlots[tierKey][slotIdx];
    if (slot.card) {
      slot.placedSprite?.destroy();
      slot.card.selected = false;
      this.currentHandData.push(slot.card);
    }

    if (shouldRender) soundFX.playCardPlace();
    card.selected = false;
    slot.card = card;
    this.bindPlacedSlotSprite(slot, tierKey, slotIdx, card);

    if (shouldRender) {
      this.renderPlayerHand(this.currentHandData, false);
    }
  }

  refreshTierEvaluationUI() {
    const headCards = this.tierSlots.head.map((s) => s.card).filter(Boolean);
    const midCards = this.tierSlots.mid.map((s) => s.card).filter(Boolean);
    const tailCards = this.tierSlots.tail.map((s) => s.card).filter(Boolean);

    const tiers = { head: headCards, mid: midCards, tail: tailCards };
    const placed = headCards.length + midCards.length + tailCards.length;
    const complete = placed === 13;
    const check = complete ? validateArrangement(headCards, midCards, tailCards, this.gameMode) : null;
    const completedEvals = check && { head: check.hEval, mid: check.mEval, tail: check.tEval };
    for (const [key, cards] of Object.entries(tiers)) {
      const required = this.tierSlots[key].length;
      const progress = this.tierProgress[key];
      if (cards.length === required) {
        const ev = completedEvals?.[key] ?? evaluateTier(cards, this.gameMode);
        this.applyBadgeFrame(this.tierBadgeSprites[key], ev.badge);
        this.tierBadgeSprites[key].setVisible(true);
        progress.setText(ev.name).setColor('#A2F0C0');
      } else {
        this.tierBadgeSprites[key].setVisible(false);
        progress.setText(`${cards.length} / ${required}`).setColor('#D1DED9');
      }
    }

    Object.values(this.tierSlots).forEach((slots) => {
      slots.forEach((s) => {
        s.sprite.setFrame(s.card ? 'card_slot_highlight' : 'card_slot_box').setDisplaySize(s.w, s.h);
      });
    });

    this.compareButton.setVisible(!this.isMultiplayer);
    this.orderHint.setVisible(this.isMultiplayer);
    this.guideHeaderTxt.setColor('#FFE4AC').setText(complete ? '已摆满 13 张' : `摆牌进度   ${placed} / 13`);
    this.validationBanner.setFrame('stamp_ready').setVisible(complete && !this.detectedSpecial);
    if (!this.isMultiplayer && check) {
      this.practice?.remember(tiers);
      if (check.valid) {
        this.guideHeaderTxt.setText('三墩顺序正确').setColor('#A2F0C0');
      } else {
        const tooStrong = check.errorTiers[0] === 'head' ? '头墩强于中墩' : '中墩强于尾墩';
        this.guideHeaderTxt.setText(`倒水 · ${tooStrong}`).setColor('#FFB59F');
        this.validationBanner.setVisible(false);
      }
    }

    // Live draft sync so server preserves placed cards and ONLY randomly fills unfilled slots on timeout!
    if (this.isMultiplayer && !this.isSpectator && this.phase === 'arranging' && !this.hasSubmittedMp) {
      wsClient.send('SYNC_DRAFT', {
        head: headCards.map((c) => c.id),
        mid: midCards.map((c) => c.id),
        tail: tailCards.map((c) => c.id)
      });
    }
  }

  updateAutoArrangeButtonState() {
    if (!this.autoArrangeBtnImg || !this.autoArrangeBtnTxt) return;
    const locked = this.isMultiplayer && (this.isRankedRoom || this.disableAutoArrange);
    this.autoArrangeBtnTxt.setText(
      this.isMultiplayer && this.isRankedRoom ? '⚔️ 排位禁自动' : locked ? '🔒 禁自动理牌' : '⇄  自动理牌'
    );
    this.autoArrangeBtnImg.setAlpha(locked ? 0.42 : 1);
    this.autoArrangeBtnTxt.setAlpha(locked ? 0.58 : 1);
  }

  cycleSmartArrangement() {
    if (this.isMultiplayer && this.hasSubmittedMp) return;
    if (this.isMultiplayer && (this.isRankedRoom || this.disableAutoArrange)) {
      soundFX.playErrorBuzz();
      this.showCenterToast(
        this.isRankedRoom
          ? '⚔️ 排位赛严禁使用自动理牌，请纯手动排兵布阵！'
          : '🚫 房主已禁用自动理牌，请手动点选或拖拽摆牌！',
        '#FFB784'
      );
      return;
    }
    if (!this.smartPlans || this.smartPlans.length === 0) {
      this.smartPlans = findBestArrangements(this.heroOriginal13, this.gameMode, this.activePosKeys?.length || 4);
    }
    const planIdx = this.smartPlanIdx % this.smartPlans.length;
    this.autoArrangeCards(planIdx);
    this.smartPlanIdx = (this.smartPlanIdx + 1) % this.smartPlans.length;
  }

  autoArrangeCards(planIdx = 0) {
    soundFX.playDealCascade(4);
    const plan = this.smartPlans[planIdx] || findBestArrangements(this.heroOriginal13, this.gameMode, this.activePosKeys?.length || 4)[0];
    this.applyExplicitPlanToSlots({
      head: sortCardsDesc(plan.head),
      mid: sortCardsDesc(plan.mid),
      tail: sortCardsDesc(plan.tail)
    });
    const caption = plan.strategy ? `${plan.strategy}   ${planIdx + 1} / ${this.smartPlans.length}` : '智能理牌';
    this.guideHeaderTxt.setText(caption).setColor('#FFE4AC');
    this.seatWidgets.bottom.setMood('happy');
  }

  resetAllCards() {
    if (this.isMultiplayer && this.hasSubmittedMp) return;
    soundFX.playCardClick();
    Object.values(this.tierSlots).forEach((slots) => {
      slots.forEach((s) => {
        if (s.placedSprite) {
          s.placedSprite.destroy();
          s.placedSprite = null;
        }
        if (s.card) {
          this.currentHandData.push(s.card);
          s.card = null;
        }
      });
    });
    this.currentHandData = this.sortBySuit
      ? sortCardsBySuit(this.currentHandData)
      : sortCardsDesc(this.currentHandData);
    this.currentHandData.forEach((c) => (c.selected = false));
    this.renderPlayerHand(this.currentHandData, false);
  }

  triggerBaodaoDeclaration() {
    if (this.phase !== 'arranging' || this.isSpectator || !this.detectedSpecial || this.hasSubmittedMp) return;
    soundFX.playWinGuzheng();

    // Place the exact Baodao / Special partition onto the 3/5/5 table slots before submitting!
    const part = this.detectedSpecial.partition || (this.smartPlans[0] || findBestArrangements(this.heroOriginal13, this.gameMode, this.activePosKeys?.length || 4)[0]);
    Object.values(this.tierSlots).forEach((slots) => {
      slots.forEach((s) => {
        s.placedSprite?.destroy();
        s.placedSprite = null;
        s.card = null;
      });
    });
    this.currentHandData = [];
    [
      { key: 'head', items: sortCardsDesc(part.head) },
      { key: 'mid', items: sortCardsDesc(part.mid) },
      { key: 'tail', items: sortCardsDesc(part.tail) }
    ].forEach((g) => {
      g.items.forEach((card, i) => {
        const slot = this.tierSlots[g.key][i];
        slot.card = card;
        this.bindPlacedSlotSprite(slot, g.key, i, card);
      });
    });
    this.renderPlayerHand([], false);
    this.validationBanner.setFrame('stamp_ready').setVisible(true);
    this.confirmAndStartShowdown(true);
  }

  triggerSurrender(skipConfirm = false) {
    if (
      this.phase !== 'arranging' ||
      this.isSpectator ||
      this.hasSubmittedMp ||
      this.hasSurrendered ||
      this.pendingActionMp
    ) {
      return;
    }
    if (this.surrenderedSeatIndex !== null && this.surrenderedSeatIndex !== undefined) {
      soundFX.playErrorBuzz();
      this.showCenterToast('本局已有其他玩家抢先投降（最多仅允许1人投降）', '#FF8B80');
      return;
    }

    // Lightweight confirmation dialog prevents accidental taps next to hand cards from locking the player's hand!
    if (!skipConfirm && window.__WEB_OVERLAY__) {
      soundFX.playCardClick();
      window.__WEB_OVERLAY__.open({
        title: '🏳️ 确认本局认输投降',
        bodyHtml: `
          <div style="font-size:15px;line-height:1.7;">
            <p>确定在本局<strong>认输投降</strong>吗？</p>
            <p style="margin-top:6px;color:var(--text-muted);font-size:13.5px;">
              • 投降后将立即盖牌收起手牌，默认向在场其余每家认输 <strong>3 水</strong>。<br/>
              • 每局最多仅允许 <strong>1 人</strong>投降（先点确认者优先）。
            </p>
          </div>
        `,
        footerButtons: [
          { label: '取消（继续摆牌）', primary: false, onClick: () => window.__WEB_OVERLAY__.close() },
          {
            label: '🏳️ 确认投降',
            primary: true,
            onClick: () => {
              window.__WEB_OVERLAY__.close();
              this.executeSurrenderConfirmed();
            }
          }
        ]
      });
      return;
    }

    this.executeSurrenderConfirmed();
  }

  executeSurrenderConfirmed() {
    if (
      this.phase !== 'arranging' ||
      this.isSpectator ||
      this.hasSubmittedMp ||
      this.hasSurrendered ||
      this.pendingActionMp
    ) {
      return;
    }
    if (this.surrenderedSeatIndex !== null && this.surrenderedSeatIndex !== undefined) {
      soundFX.playErrorBuzz();
      this.showCenterToast('本局已有其他玩家抢先投降（最多仅允许1人投降）', '#FF8B80');
      return;
    }

    if (this.isMultiplayer) {
      const sent = wsClient.send('SURRENDER_ROUND', {});
      if (!sent) {
        soundFX.playErrorBuzz();
        this.showCenterToast('网络重连中，请稍候再试', '#FF8B80');
        return;
      }
      soundFX.playCardPlace();
      // Do NOT set `hasSubmittedMp = true` or `hasSurrendered = true` until server confirms via ROOM_STATE!
      // That way if another player beat us by milliseconds, `handleServerActionError()` unlocks immediately!
      this.pendingActionMp = 'surrender';
      this.confirmBtnLabel?.setText('🏳️ 提交投降中…');
      this.updateCountdownDisplay();
      this.pendingActionTimer = setTimeout(() => {
        if (this.pendingActionMp === 'surrender') {
          this.handleServerActionError();
        }
      }, 3500);
      return;
    }

    // Offline Single-Player Surrender: hero pays 3 water to each of the 3 AIs (-9 water total)
    soundFX.playErrorBuzz();
    this.hasSurrendered = true;
    this.surrenderedSeatIndex = 0;
    this.phase = 'showdown';
    this.isDraggingCard = false;
    this.clearHandAndSlots();
    this.baodaoBanner?.setVisible(false);
    this.specialBannerBtn.setVisible(false);
    this.validationBanner.setVisible(false);
    this.surrenderBtnContainer?.setVisible(false);
    this.playZoneContainer.setVisible(false);
    this.rebuildOpponentDecks(false);
    POS_KEYS.forEach((pk) => this.seatWidgets[pk].setStamp(null));

    const bestHero = this.smartPlans[0] || findBestArrangements(this.heroOriginal13)[0];
    const playersMap = {
      bottom: { head: bestHero.head, mid: bestHero.mid, tail: bestHero.tail, surrendered: true },
      left: { head: this.aiPlans.left.head, mid: this.aiPlans.left.mid, tail: this.aiPlans.left.tail, special: this.aiPlans.left.special, useSpecial: Boolean(this.aiPlans.left.special) },
      top: { head: this.aiPlans.top.head, mid: this.aiPlans.top.mid, tail: this.aiPlans.top.tail, special: this.aiPlans.top.special, useSpecial: Boolean(this.aiPlans.top.special) },
      right: { head: this.aiPlans.right.head, mid: this.aiPlans.right.mid, tail: this.aiPlans.right.tail, special: this.aiPlans.right.special, useSpecial: Boolean(this.aiPlans.right.special) }
    };

    const rawSettle = settleFourPlayerRound(playersMap, 1000);
    const legacyMap = { bottom: 'hero', left: 'sanfang', top: 'ajie', right: 'laolin' };
    const scoresForModal = {};
    const heroCoinsBeforeSurr = this.scores.hero;
    for (const pk of POS_KEYS) {
      const lid = legacyMap[pk];
      this.scores[lid] = Math.max(0, this.scores[lid] + rawSettle.results[pk].coinDelta);
      scoresForModal[pk] = this.scores[lid];
    }

    const heroRes = rawSettle.results.bottom;
    const heroShotBySurr = (rawSettle.shootouts || []).filter((sh) => sh.target === 'bottom').length;
    const offlineUnlocked =
      window.__WEB_OVERLAY__?.recordOfflineRoundAchievements({
        coinsBeforeRound: heroCoinsBeforeSurr,
        netWater: heroRes.netWater,
        isTopWinner: rawSettle.topWinner === 'bottom',
        shotOthers: heroRes.shotOthers || 0,
        shotByOthers: heroShotBySurr,
        isHomerun: rawSettle.homerunWinner === 'bottom',
        wasVictimOfHomerun: Boolean(rawSettle.homerunWinner && rawSettle.homerunWinner !== 'bottom'),
        isFoul: false,
        isSurrendered: true,
        surrenderDoubledByHomerun: Boolean(rawSettle.surrenderDoubledByHomerun),
        usedSpecial: false
      }) || [];

    const mappedSettlement = {
      ...rawSettle,
      playersMap,
      customNames: { bottom: '我（本家）', top: '榕城阿杰', left: '三坊七巷', right: '马尾老林' },
      scoresForModal,
      myNewlyUnlocked: offlineUnlocked,
      roundCurrent: this.roundCurrent,
      roundTotal: this.roundTotal
    };
    this.lastSettlement = mappedSettlement;
    this.runShowdownSequence(mappedSettlement);
  }

  // ===========================================================================
  // CONFIRM ARRANGEMENT & SHOWDOWN (OFFLINE & AUTHORITATIVE MULTIPLAYER)
  // ===========================================================================
  confirmAndStartShowdown(useSpecial = false) {
    if (this.phase === 'settled') {
      this.advanceToNextRound();
      return;
    }
    if (this.phase !== 'arranging') return;
    if (this.isMultiplayer && (this.hasSubmittedMp || this.pendingActionMp)) {
      this.showCenterToast('您已锁定摆牌，正在等待其余牌友完成理牌…', '#FFE49E');
      return;
    }

    let head = this.tierSlots.head.map((s) => s.card).filter(Boolean);
    let mid = this.tierSlots.mid.map((s) => s.card).filter(Boolean);
    let tail = this.tierSlots.tail.map((s) => s.card).filter(Boolean);

    if (head.length === 0 && mid.length === 0 && tail.length === 0 && !(this.isMultiplayer && this.disableAutoArrange)) {
      this.autoArrangeCards(0);
      head = this.tierSlots.head.map((s) => s.card).filter(Boolean);
      mid = this.tierSlots.mid.map((s) => s.card).filter(Boolean);
      tail = this.tierSlots.tail.map((s) => s.card).filter(Boolean);
    } else if (head.length !== 3 || mid.length !== 5 || tail.length !== 5) {
      soundFX.playErrorBuzz();
      this.showCenterToast(
        this.isMultiplayer && this.disableAutoArrange
          ? '请先手动摆满 13 张牌（头墩3张、中墩5张、尾墩5张）！'
          : '请先摆满 13 张牌（或点击「自动理牌」一键排好）！',
        '#FFD580'
      );
      return;
    }

    // Do NOT block foul ("不限制倒水摆放，一旦倒水，默认按被其他玩家打枪")!

    // MULTIPLAYER PATH: Send authoritative arrangement over WebSocket (unlocks automatically if rejected/dropped!)
    if (this.isMultiplayer) {
      const sent = wsClient.send('SUBMIT_ARRANGEMENT', { head, mid, tail, useSpecial });
      if (!sent) {
        soundFX.playErrorBuzz();
        this.showCenterToast('网络重连中，请稍候再点击确认摆牌', '#FF8B80');
        return;
      }
      soundFX.playCardPlace();
      this.pendingActionMp = 'submit';
      this.baodaoBanner?.setVisible(false);
      this.updateCountdownDisplay();
      this.confirmBtnLabel?.setText(useSpecial && this.detectedSpecial ? `📢 已${this.detectedSpecial.name}…` : '⏳ 等待其余牌友…');
      this.seatWidgets.bottom.setStamp('stamp_ready');
      this.pendingActionTimer = setTimeout(() => {
        if (this.pendingActionMp === 'submit') {
          this.handleServerActionError();
        }
      }, 3500);
      return;
    }

    // OFFLINE PRACTICE PATH: Run local showdown immediately
    this.phase = 'showdown';
    this.baodaoBanner?.setVisible(false);
    this.surrenderBtnContainer?.setVisible(false);
    this.specialBannerBtn.setVisible(false);
    this.validationBanner.setVisible(false);
    this.playZoneContainer.setVisible(false);
    this.rebuildOpponentDecks(false);
    POS_KEYS.forEach((pk) => this.seatWidgets[pk].setStamp(null));

    const playersMap = {
      bottom: { head, mid, tail, special: this.detectedSpecial, useSpecial },
      left: { head: this.aiPlans.left.head, mid: this.aiPlans.left.mid, tail: this.aiPlans.left.tail },
      top: { head: this.aiPlans.top.head, mid: this.aiPlans.top.mid, tail: this.aiPlans.top.tail },
      right: { head: this.aiPlans.right.head, mid: this.aiPlans.right.mid, tail: this.aiPlans.right.tail }
    };

    const rawSettle = settleFourPlayerRound(playersMap, 1000);
    const legacyMap = { bottom: 'hero', left: 'sanfang', top: 'ajie', right: 'laolin' };
    const heroCoinsBefore = this.scores.hero;
    const scoresForModal = {};
    for (const pk of POS_KEYS) {
      const lid = legacyMap[pk];
      this.scores[lid] = Math.max(0, this.scores[lid] + rawSettle.results[pk].coinDelta);
      scoresForModal[pk] = this.scores[lid];
    }

    const heroRes = rawSettle.results.bottom;
    const heroShotBy = (rawSettle.shootouts || []).filter((sh) => sh.target === 'bottom').length;
    const offlineUnlocked =
      window.__WEB_OVERLAY__?.recordOfflineRoundAchievements({
        coinsBeforeRound: heroCoinsBefore,
        netWater: heroRes.netWater,
        isTopWinner: rawSettle.topWinner === 'bottom',
        shotOthers: heroRes.shotOthers || 0,
        shotByOthers: heroShotBy,
        isHomerun: rawSettle.homerunWinner === 'bottom',
        wasVictimOfHomerun: Boolean(rawSettle.homerunWinner && rawSettle.homerunWinner !== 'bottom'),
        isFoul: Boolean(heroRes.evals?.isFoul),
        isSurrendered: false,
        surrenderDoubledByHomerun: Boolean(rawSettle.surrenderDoubledByHomerun),
        usedSpecial: Boolean(heroRes.evals?.special),
        headCategory: heroRes.evals?.head?.category || 0,
        midCategory: heroRes.evals?.mid?.category || 0,
        tailCategory: heroRes.evals?.tail?.category || 0,
        midCards: mid,
        tailCards: tail
      }) || [];

    const mappedSettlement = {
      ...rawSettle,
      playersMap,
      customNames: { bottom: '我（本家）', top: '榕城阿杰', left: '三坊七巷', right: '马尾老林' },
      scoresForModal,
      myNewlyUnlocked: offlineUnlocked,
      roundCurrent: this.roundCurrent,
      roundTotal: this.roundTotal
    };
    this.lastSettlement = mappedSettlement;
    this.runShowdownSequence(mappedSettlement);
  }

  runShowdownSequence(settlement) {
    this.endPractice();
    const stepMs = this.fastShowdown ? 340 : 740;

    this.time.delayedCall(80, () => {
      soundFX.playTierReveal(0);
      this.renderShowdownTierForAll('head', settlement.playersMap, settlement);
    });
    this.time.delayedCall(80 + stepMs, () => {
      soundFX.playTierReveal(1);
      this.renderShowdownTierForAll('mid', settlement.playersMap, settlement);
    });
    this.time.delayedCall(80 + stepMs * 2, () => {
      soundFX.playTierReveal(2);
      this.renderShowdownTierForAll('tail', settlement.playersMap, settlement);
    });

    let cursorTime = 160 + stepMs * 3;
    const shotDelay = this.fastShowdown ? 240 : settlement.shootouts.length > 3 ? 400 : 720;
    settlement.shootouts.forEach((shot) => {
      this.time.delayedCall(cursorTime, () => {
        this.playShootoutAnimation(shot.shooter, shot.target, shot.bonusWater);
      });
      cursorTime += shotDelay;
    });

    if (settlement.homerunWinner) {
      this.time.delayedCall(cursorTime, () => {
        this.playHomerunCelebration();
      });
      cursorTime += this.fastShowdown ? 500 : 980;
    }

    this.time.delayedCall(cursorTime, () => {
      this.finalizeShowdownPayouts(settlement);
    });
  }

  renderShowdownTierForAll(tierKey, playersMap, settlement) {
    const activeKeys = settlement.activePosKeys || Object.keys(playersMap);
    const isCrowded = this.maxPlayers > 4 || activeKeys.length > 4;
    const layouts = isCrowded
      ? {
          bottom: { cx: 960, baseY: 615, rowDy: 50, cardW: 48, cardH: 51, spreadX: 50, badgeOffsetX: 170 },
          p8_1: { cx: 1445, baseY: 562, rowDy: 42, cardW: 37, cardH: 40, spreadX: 39, badgeOffsetX: -136 },
          p8_2: { cx: 1465, baseY: 382, rowDy: 42, cardW: 37, cardH: 40, spreadX: 39, badgeOffsetX: -136 },
          p8_3: { cx: 1300, baseY: 202, rowDy: 42, cardW: 37, cardH: 40, spreadX: 39, badgeOffsetX: 136 },
          p8_4: { cx: 920, baseY: 198, rowDy: 42, cardW: 37, cardH: 40, spreadX: 39, badgeOffsetX: 136 },
          p8_5: { cx: 540, baseY: 202, rowDy: 42, cardW: 37, cardH: 40, spreadX: 39, badgeOffsetX: 136 },
          p8_6: { cx: 455, baseY: 382, rowDy: 42, cardW: 37, cardH: 40, spreadX: 39, badgeOffsetX: 136 },
          p8_7: { cx: 475, baseY: 562, rowDy: 42, cardW: 37, cardH: 40, spreadX: 39, badgeOffsetX: 136 }
        }
      : {
          top: { cx: 960, baseY: 210, rowDy: 48, cardW: 44, cardH: 47, spreadX: 46, badgeOffsetX: 152 },
          left: { cx: 458, baseY: 368, rowDy: 50, cardW: 45, cardH: 48, spreadX: 47, badgeOffsetX: 155 },
          right: { cx: 1462, baseY: 368, rowDy: 50, cardW: 45, cardH: 48, spreadX: 47, badgeOffsetX: -155 },
          bottom: { cx: 960, baseY: 556, rowDy: 68, cardW: 62, cardH: 65, spreadX: 66, badgeOffsetX: 205 }
        };
    const rowIdx = { head: 0, mid: 1, tail: 2 }[tierKey];

    for (const pk of activeKeys) {
      const cfg = layouts[pk];
      if (!cfg) continue;
      const cards = sortCardsDesc(playersMap[pk][tierKey]);
      const y = cfg.baseY + rowIdx * cfg.rowDy;

      cards.forEach((c, i) => {
        const norm = cards.length > 1 ? i - (cards.length - 1) * 0.5 : 0;
        const x = cfg.cx + norm * cfg.spreadX;
        const sp = this.add.image(x, y, 'cards_atlas', `slot_card_${c.suit}_${c.rank}`).setDisplaySize(8, 8);
        this.showdownLayer.add(sp);
        this.tweens.add({
          targets: sp,
          displayWidth: cfg.cardW,
          displayHeight: cfg.cardH,
          duration: 200,
          ease: 'Back.easeOut'
        });
      });

      const ev = settlement.results[pk].evals[tierKey];
      const bx = cfg.cx + cfg.badgeOffsetX;
      const badge =
        ev.badge === 'rank_wutong'
          ? this.add.image(bx, y, 'rank_wutong_tex')
          : this.add.image(bx, y, 'vfx_badges_atlas', ev.badge);
      badge.setScale(pk === 'bottom' ? (isCrowded ? 0.52 : 0.62) : isCrowded ? 0.42 : 0.5).setAlpha(0);
      this.showdownLayer.add(badge);
      this.tweens.add({ targets: badge, alpha: 1, duration: 190 });

      const tWater = settlement.results[pk].tierWater[tierKey];
      const wOffset = isCrowded ? (cfg.badgeOffsetX > 0 ? 52 : -52) : cfg.badgeOffsetX > 0 ? 64 : -64;
      const wTxt = this.add
        .text(bx + wOffset, y, tWater >= 0 ? `+${tWater}` : `${tWater}`, {
          fontFamily: 'Georgia, sans-serif',
          fontSize: pk === 'bottom' ? (isCrowded ? '18px' : '20px') : isCrowded ? '14px' : '16px',
          fontStyle: 'bold',
          color: tWater >= 0 ? '#84F5A4' : '#FF857A',
          stroke: '#061A12',
          strokeThickness: 3
        })
        .setOrigin(0.5);
      this.showdownLayer.add(wTxt);
    }
  }

  playShootoutAnimation(shooterPos, targetPos, bonusWater) {
    soundFX.playShootoutGun();
    const sW = this.seatWidgets[shooterPos];
    const tW = this.seatWidgets[targetPos];
    sW.setMood('happy');
    tW.setMood('surprised');

    const sx = sW.showdownOrigin.x;
    const sy = sW.showdownOrigin.y;
    const tx = tW.showdownOrigin.x;
    const ty = tW.showdownOrigin.y;
    const angle = Math.atan2(ty - sy, tx - sx);

    const gun = this.add
      .image(sx, sy, 'vfx_badges_atlas', 'vfx_shoot_gun')
      .setScale(0.75)
      .setFlipY(Math.abs(angle) > Math.PI * 0.5)
      .setRotation(angle);
    const flash = this.add
      .image(sx + Math.cos(angle) * 65, sy + Math.sin(angle) * 65, 'vfx_badges_atlas', 'vfx_muzzle_flash')
      .setScale(0.7)
      .setBlendMode(Phaser.BlendModes.ADD);
    const crosshair = this.add.image(tx, ty, 'vfx_badges_atlas', 'vfx_crosshair').setScale(1.1);
    const crater = this.add.image(tx, ty, 'vfx_badges_atlas', 'vfx_bullet_hole').setScale(0.85).setAlpha(0);

    const boomTxt = this.add
      .text((sx + tx) * 0.5, (sy + ty) * 0.5 - 24, `🔫 打枪! +${bonusWater}水`, {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: '26px',
        fontStyle: 'bold',
        color: '#FFE680',
        stroke: '#3B1106',
        strokeThickness: 5
      })
      .setOrigin(0.5);

    this.vfxLayer.add([gun, flash, crosshair, crater, boomTxt]);
    this.cameras.main.shake(160, 0.004);

    this.tweens.add({ targets: crosshair, scale: 0.72, duration: 180 });
    this.tweens.add({ targets: crater, alpha: 1, duration: 120, delay: 110 });
    this.tweens.add({ targets: flash, alpha: 0, scale: 1.15, duration: 220 });
    this.tweens.add({
      targets: [gun, crosshair, boomTxt],
      alpha: 0,
      delay: 600,
      duration: 220,
      onComplete: () => {
        gun.destroy();
        flash.destroy();
        crosshair.destroy();
        boomTxt.destroy();
      }
    });
  }

  playHomerunCelebration() {
    soundFX.playWinGuzheng();
    const banner = this.add.image(960, 440, 'vfx_badges_atlas', 'vfx_homerun_banner').setScale(0.3);
    this.vfxLayer.add(banner);
    this.cameras.main.shake(260, 0.006);
    this.tweens.add({ targets: banner, scale: 1.0, duration: 380, ease: 'Back.easeOut' });
  }

  finalizeShowdownPayouts(settlement) {
    this.phase = 'settled';
    soundFX.playWinGuzheng();

    const winnerPos = settlement.topWinner;
    const winWidget = this.seatWidgets[winnerPos];

    if (this.winnerBurstSprite) this.winnerBurstSprite.destroy();
    this.winnerBurstSprite = this.add
      .image(winWidget.avatarX, winWidget.avatarY, 'vfx_badges_atlas', 'vfx_win_burst')
      .setScale(0.88)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(38);
    this.tweens.add({ targets: this.winnerBurstSprite, angle: 180, duration: 4000, repeat: -1 });

    const scoreBannerY = {
      top: 162,
      left: 320,
      right: 320,
      bottom: this.maxPlayers > 4 ? 568 : 506,
      p8_1: 522,
      p8_2: 342,
      p8_3: 162,
      p8_4: 158,
      p8_5: 162,
      p8_6: 342,
      p8_7: 522
    };
    const chipFrames = ['chip_gold_single', 'chip_red_single', 'chip_purple_single'];

    for (const [pk, res] of Object.entries(settlement.results)) {
      const w = this.seatWidgets[pk];
      w.updateScore(settlement.scoresForModal[pk]);

      if (pk === winnerPos) {
        w.setMood('happy');
        w.setStamp('stamp_winner');
        w.halo.setVisible(true);
      } else if (res.evals.isFoul) {
        w.setMood('surprised');
        w.setStamp('stamp_daoshui');
      } else if (res.netWater > 0) {
        w.setMood('happy');
      } else if (res.netWater < -4) {
        w.setMood('surprised');
      } else {
        w.setMood('normal');
      }

      const statusPrefix = res.evals.isSurrendered
        ? '🏳️ 投降 '
        : res.evals.isFoul
        ? '⚠️ 倒水 '
        : res.evals.special
        ? `📢 ${res.evals.special.name} `
        : '';
      const floatTxt = this.add
        .text(
          w.showdownOrigin.x,
          scoreBannerY[pk],
          `${statusPrefix}${res.netWater >= 0 ? '+' : ''}${res.netWater} 水 (${res.coinDelta >= 0 ? '+' : ''}${res.coinDelta.toLocaleString()})`,
          {
            fontFamily: '"PingFang SC", Georgia, sans-serif',
            fontSize: '23px',
            fontStyle: 'bold',
            color: res.netWater >= 0 ? '#FFE875' : '#FF8278',
            stroke: '#1B0B04',
            strokeThickness: 5
          }
        )
        .setOrigin(0.5);
      this.vfxLayer.add(floatTxt);

      if (res.netWater < 0) {
        for (let k = 0; k < 5; k++) {
          const fc = this.add.image(w.avatarX, w.avatarY, 'game_ui_atlas', chipFrames[k % 3]).setScale(0.62);
          this.vfxLayer.add(fc);
          this.tweens.add({
            targets: fc,
            x: winWidget.avatarX,
            y: winWidget.avatarY,
            delay: k * 65,
            duration: 480,
            ease: 'Cubic.easeInOut',
            onComplete: () => fc.destroy()
          });
        }
      }
    }

    this.confirmBtnLabel?.setText('▶  继续下一局');

    if (!window.__SUPPRESS_AUTO_MODAL__) {
      this.time.delayedCall(this.fastShowdown ? 450 : 900, () => {
        if (this.phase === 'settled') {
          window.__WEB_OVERLAY__?.openRoundResultModal(
            settlement,
            { current: settlement.roundCurrent, total: settlement.roundTotal },
            settlement.scoresForModal,
            (resetMatch) => this.advanceToNextRound(resetMatch),
            settlement.customNames,
            settlement.hostKickMeta || null
          );
        }
      });
    }
  }

  advanceToNextRound(resetMatch = false) {
    if (this.isSpectator) return;
    if (this.isMultiplayer) {
      this.confirmBtnLabel?.setText('⏳ 已准备下一局…');
      wsClient.send('NEXT_ROUND_READY', {});
      return;
    }

    if (resetMatch || this.roundCurrent >= this.roundTotal) {
      this.roundCurrent = 1;
      this.scores = { hero: 150000, sanfang: 150000, ajie: 150000, laolin: 150000 };
    } else {
      this.roundCurrent++;
    }
    this.startNewRound(false);
  }

  showCenterToast(msg, color = '#FFE5AC') {
    if (this.activeToast) this.activeToast.destroy();
    const c = this.add.container(960, 286).setDepth(110);
    const bg = this.add.graphics();
    bg.fillStyle(0x1b0e08, 0.92);
    bg.fillRoundedRect(-310, -28, 620, 56, 26);
    bg.lineStyle(2, 0xe8b968, 0.9);
    bg.strokeRoundedRect(-310, -28, 620, 56, 26);
    const t = this.add
      .text(0, 0, msg, { fontFamily: '"PingFang SC", sans-serif', fontSize: '20px', fontStyle: '600', color })
      .setOrigin(0.5);
    c.add([bg, t]);
    this.activeToast = c;
    this.time.delayedCall(2200, () => {
      if (this.activeToast === c) {
        c.destroy();
        this.activeToast = null;
      }
    });
  }

  // ===========================================================================
  // TOP HUD & BOTTOM BAR
  // ===========================================================================
  createTopHud() {
    const depth = 70;

    const plaque = this.add
      .image(14, 10, 'game_ui_atlas', 'title_plaque')
      .setOrigin(0, 0)
      .setScale(0.92)
      .setDepth(depth)
      .setInteractive({ useHandCursor: true });
    plaque.on('pointerdown', () => {
      soundFX.playCardClick();
      window.__WEB_OVERLAY__?.openAssetGalleryModal();
    });

    const rx = 20;
    const ry = 136;
    const rw = 258;
    const rh = 152;
    const roomPanel = this.add.graphics().setDepth(depth);
    roomPanel.fillStyle(0x160f0b, 0.72);
    roomPanel.fillRoundedRect(rx, ry, rw, rh, 12);
    roomPanel.lineStyle(1, 0xc8a464, 0.48);
    roomPanel.strokeRoundedRect(rx, ry, rw, rh, 12);

    this.roomIdTxt = this.add
      .text(rx + 18, ry + 15, '单机练习', { fontFamily: '"PingFang SC", sans-serif', fontSize: '19px', color: '#EADCC6' })
      .setDepth(depth + 1);
    this.modeTxt = this.add
      .text(rx + 18, ry + 48, '玩法：十三水（经典）', { fontFamily: '"PingFang SC", sans-serif', fontSize: '19px', color: '#EADCC6' })
      .setDepth(depth + 1);
    this.playersCountTxt = this.add
      .text(rx + 18, ry + 81, '人数：4/4', { fontFamily: '"PingFang SC", sans-serif', fontSize: '19px', color: '#EADCC6' })
      .setDepth(depth + 1);
    this.roundText = this.add
      .text(rx + 18, ry + 114, `局数：第 ${this.roundCurrent}/${this.roundTotal} 局`, {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: '19px',
        color: '#EADCC6'
      })
      .setDepth(depth + 1);

    const copyZone = this.add.zone(rx + 220, ry + 22, 34, 30).setDepth(depth + 2).setInteractive({ useHandCursor: true });
    copyZone.on('pointerdown', () => {
      if (!this.mpRoom) return;
      soundFX.playCardClick();
      const code = this.mpRoom.id;
      navigator.clipboard?.writeText(code).catch(() => {});
      this.showCenterToast(`已复制房间号：${code}`, '#9BF5B4');
    });

    this.copyRoomIcon = this.add.graphics().setDepth(depth + 1);
    this.copyRoomIcon.lineStyle(1.5, 0xd8c39e, 0.85);
    this.copyRoomIcon.strokeRoundedRect(rx + 214, ry + 16, 14, 16, 2);
    this.copyRoomIcon.strokeRoundedRect(rx + 219, ry + 12, 14, 16, 2);

    this.leaveTableBtn = this.add.container(rx + 129, ry + 178).setDepth(depth + 1);
    const lvBg = this.add
      .image(0, 0, 'game_ui_atlas', 'btn_secondary_dark')
      .setDisplaySize(256, 50)
      .setInteractive({ useHandCursor: true });
    this.leaveTableLabel = this.add
      .text(0, 0, '返回首页', { fontFamily: '"PingFang SC", sans-serif', fontSize: '21px', color: '#F5DEC0' })
      .setOrigin(0.5);
    lvBg.on('pointerdown', () => {
      soundFX.playCardClick();
      if (this.isMultiplayer) {
        wsClient.send('LEAVE_ROOM', {});
      } else if (this.phase === 'showdown') {
        this.showCenterToast('正在比牌，结算后可返回首页');
      } else {
        this.endPractice();
        this.deadlineTs = 0;
        this.phase = 'waiting';
        window.__AUTH_LOBBY_UI__?.showAuthScreen();
      }
    });
    this.leaveTableBtn.add([lvBg, this.leaveTableLabel]);

    // Real-time WebSocket Ping indicator in upper right
    this.netStatusTxt = this.add
      .text(1412, 52, '● 联机 12ms', {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: '15px',
        color: '#88F2A6',
        backgroundColor: 'rgba(14,24,18,0.68)',
        padding: { x: 10, y: 5 }
      })
      .setOrigin(0.5)
      .setDepth(depth)
      .setVisible(false);

    const topBtns = [
      { glyph: '🏆', label: '成就', x: 1536, isEmoji: true, onClick: () => window.__WEB_OVERLAY__?.openAchievementsModal('all') },
      { glyph: '📮', label: '反馈', x: 1620, isEmoji: true, onClick: () => window.__WEB_OVERLAY__?.openFeedbackModal('submit') },
      { glyph: 'i', label: '规则', x: 1704, onClick: () => window.__WEB_OVERLAY__?.openRulesModal() },
      { glyph: '?', label: '帮助', x: 1788, onClick: () => window.__WEB_OVERLAY__?.openHelpModal() },
      { glyph: '⚙', label: '设置', x: 1872, onClick: () => window.__WEB_OVERLAY__?.openSettingsModal() }
    ];
    topBtns.forEach((b) => {
      const btn = this.add
        .image(b.x, 52, 'game_ui_atlas', 'btn_circle_hud')
        .setScale(0.94)
        .setDepth(depth)
        .setInteractive({ useHandCursor: true });
      this.add
        .text(b.x, b.isEmoji ? 39 : 38, b.glyph, {
          fontFamily: b.isEmoji ? '"Apple Color Emoji", "PingFang SC", sans-serif' : 'Georgia, sans-serif',
          fontSize: b.isEmoji ? '23px' : '28px',
          fontStyle: 'bold',
          color: '#F2F4F8'
        })
        .setOrigin(0.5)
        .setDepth(depth + 1);
      this.add
        .text(b.x, 66, b.label, { fontFamily: '"PingFang SC", sans-serif', fontSize: '15px', color: '#D7DEE8' })
        .setOrigin(0.5)
        .setDepth(depth + 1);
      btn.on('pointerover', () => btn.setScale(1.02));
      btn.on('pointerout', () => btn.setScale(0.94));
      btn.on('pointerdown', () => {
        if (
          window.__WEB_OVERLAY__?.isOpen() ||
          document.getElementById('auth-screen')?.classList.contains('active') ||
          document.getElementById('lobby-screen')?.classList.contains('active')
        ) {
          return;
        }
        soundFX.playCardClick();
        b.onClick();
      });
    });

    // Unclaimed achievement red-dot badge on the top-right 🏆 HUD button
    this.achHudBadge = this.add.container(1562, 24).setDepth(depth + 3).setVisible(false);
    const achDot = this.add.graphics();
    achDot.fillStyle(0xd9261c, 1);
    achDot.fillCircle(0, 0, 12);
    achDot.lineStyle(2, 0xffe49c, 1);
    achDot.strokeCircle(0, 0, 12);
    this.achHudBadgeTxt = this.add
      .text(0, 0, '1', { fontFamily: 'Georgia, sans-serif', fontSize: '13px', fontStyle: 'bold', color: '#FFFFFF' })
      .setOrigin(0.5);
    this.achHudBadge.add([achDot, this.achHudBadgeTxt]);
    this.updateAchievementHudBadge();
  }

  updateAchievementHudBadge() {
    if (!this.achHudBadge || !this.achHudBadgeTxt) return;
    const count = window.__WEB_OVERLAY__?.getUnclaimedCount?.() || 0;
    if (count > 0) {
      this.achHudBadgeTxt.setText(count > 9 ? '9+' : String(count));
      this.achHudBadge.setVisible(true);
    } else {
      this.achHudBadge.setVisible(false);
    }
    if (!this.isMultiplayer) {
      this.syncOfflineHeroCurseTitle();
    }
  }

  syncOfflineHeroCurseTitle() {
    const ct = window.__WEB_OVERLAY__?.getActiveCurseTitleForUI?.() || null;
    this.seatWidgets?.bottom?.setCurseTitle?.(ct);
  }

  createBottomControls() {
    const depth = 72;
    const barY = 1022;
    this.bottomControlsContainer = this.add.container(0, 0).setDepth(depth);

    const chatBtn = this.add
      .image(64, barY, 'game_ui_atlas', 'btn_circle_hud')
      .setScale(0.95)
      .setTint(0xf5d498)
      .setDepth(depth)
      .setInteractive({ useHandCursor: true });

    const bubble = this.add.graphics().setDepth(depth + 1);
    bubble.fillStyle(0xf6dfb2, 0.95);
    bubble.fillRoundedRect(46, barY - 13, 36, 24, 10);
    bubble.fillTriangle(54, barY + 10, 62, barY + 10, 50, barY + 18);
    bubble.fillStyle(0x2a180c, 1);
    bubble.fillCircle(56, barY - 1, 2.5);
    bubble.fillCircle(64, barY - 1, 2.5);
    bubble.fillCircle(72, barY - 1, 2.5);

    chatBtn.on('pointerdown', () => {
      soundFX.playCardClick();
      window.__AUTH_LOBBY_UI__?.toggleRoomChatPopover();
    });

    // First-10-Seconds Surrender Button at (222, 1022) — zero overlap with Chat (64) or Sort (472)
    this.surrenderBtnContainer = this.add.container(222, barY).setVisible(false);
    this.surrenderBtnBg = this.add
      .image(0, 0, 'game_ui_atlas', 'btn_secondary_dark')
      .setDisplaySize(202, 62)
      .setTint(0xff9f8e)
      .setInteractive({ useHandCursor: true });
    this.surrenderBtnLabel = this.add
      .text(0, 0, '🏳️  投降', {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: '20px',
        fontStyle: 'bold',
        color: '#FFD8CC'
      })
      .setOrigin(0.5);
    this.surrenderBtnBg.on('pointerdown', () => {
      this.tweens.add({ targets: this.surrenderBtnContainer, scale: 0.92, duration: 85, yoyo: true });
      this.triggerSurrender();
    });
    this.surrenderBtnContainer.add([this.surrenderBtnBg, this.surrenderBtnLabel]);
    this.bottomControlsContainer.add(this.surrenderBtnContainer);

    const secButtons = [
      {
        x: 472,
        w: 262,
        label: '☰  牌型排序 ▼',
        onClick: () => {
          if (this.phase !== 'arranging' || (this.isMultiplayer && this.hasSubmittedMp)) return;
          soundFX.playCardClick();
          this.sortBySuit = !this.sortBySuit;
          this.currentHandData = this.sortBySuit
            ? sortCardsBySuit(this.currentHandData)
            : sortCardsDesc(this.currentHandData);
          this.renderPlayerHand(this.currentHandData, false);
          this.showCenterToast(this.sortBySuit ? '已切换为：按花色分组排序' : '已切换为：按牌面点数排序');
        }
      },
      {
        x: 765,
        w: 262,
        label: '⇄  自动理牌',
        onClick: () => {
          if (this.phase === 'settled') {
            this.advanceToNextRound();
            return;
          }
          if (this.phase !== 'arranging' || (this.isMultiplayer && this.hasSubmittedMp)) return;
          this.cycleSmartArrangement();
        }
      },
      {
        x: 1052,
        w: 236,
        label: '✦  清空',
        onClick: () => {
          if (this.phase === 'settled' && this.lastSettlement) {
            window.__WEB_OVERLAY__?.openRoundResultModal(
              this.lastSettlement,
              { current: this.lastSettlement.roundCurrent, total: this.lastSettlement.roundTotal },
              this.lastSettlement.scoresForModal,
              (r) => this.advanceToNextRound(r),
              this.lastSettlement.customNames,
              this.lastSettlement.hostKickMeta || null
            );
            return;
          }
          if (this.phase !== 'arranging' || (this.isMultiplayer && this.hasSubmittedMp)) return;
          this.resetAllCards();
        }
      }
    ];

    secButtons.forEach((cfg, idx) => {
      const img = this.add
        .image(cfg.x, barY, 'game_ui_atlas', 'btn_secondary_dark')
        .setDisplaySize(cfg.w, 68)
        .setInteractive({ useHandCursor: true });
      const txt = this.add
        .text(cfg.x, barY, cfg.label, { fontFamily: '"PingFang SC", sans-serif', fontSize: '23px', fontStyle: '600', color: '#F5E4BE' })
        .setOrigin(0.5);
      img.on('pointerdown', cfg.onClick);
      if (idx === 1) {
        this.autoArrangeBtnImg = img;
        this.autoArrangeBtnTxt = txt;
      }
      this.bottomControlsContainer.add([img, txt]);
    });

    const confirmX = 1372;
    const confirmBtn = this.add
      .image(confirmX, barY, 'game_ui_atlas', 'btn_primary_gold')
      .setScale(0.96)
      .setInteractive({ useHandCursor: true });

    this.confirmBtnLabel = this.add
      .text(confirmX, barY - 1, '✔  确认摆牌', {
        fontFamily: '"PingFang SC", sans-serif',
        fontSize: '28px',
        fontStyle: 'bold',
        color: '#4B2404'
      })
      .setOrigin(0.5);

    confirmBtn.on('pointerdown', () => {
      this.tweens.add({ targets: confirmBtn, scale: 0.9, duration: 90, yoyo: true });
      this.confirmAndStartShowdown(false);
    });

    const foldX = 1830;
    const foldBtn = this.add
      .image(foldX, barY, 'game_ui_atlas', 'btn_secondary_dark')
      .setDisplaySize(148, 56)
      .setInteractive({ useHandCursor: true });

    const foldTxt = this.add
      .text(foldX, barY, '» 收起手牌', { fontFamily: '"PingFang SC", sans-serif', fontSize: '18px', color: '#EAD7B0' })
      .setOrigin(0.5);

    this.handCollapsed = false;
    foldBtn.on('pointerdown', () => {
      if (this.phase !== 'arranging') return;
      soundFX.playCardClick();
      this.handCollapsed = !this.handCollapsed;
      this.handCards.forEach((c) => {
        this.tweens.add({
          targets: [c.sprite, c.shadow, c.glow].filter(Boolean),
          y: `+=${this.handCollapsed ? 185 : -185}`,
          duration: 260,
          ease: 'Cubic.easeOut'
        });
      });
    });

    this.bottomControlsContainer.add([confirmBtn, this.confirmBtnLabel, foldBtn, foldTxt]);
  }
}
