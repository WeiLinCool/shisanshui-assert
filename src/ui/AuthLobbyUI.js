import { wsClient } from '../net/WsClient.js';
import { soundFX } from '../audio/SoundManager.js';

/**
 * Manages Login/Register, Real-Time Teahouse Lobby, Spectator Mode Controls,
 * and In-Room Waiting/Preparation Overlay (`src/ui/AuthLobbyUI.js`).
 */
export class AuthLobbyUI {
  constructor({ overlay, getScene, onScreenChange }) {
    this.overlay = overlay;
    this.getScene = getScene;
    this.onScreenChange = onScreenChange;

    this.authScreen = document.getElementById('auth-screen');
    this.lobbyScreen = document.getElementById('lobby-screen');
    this.waitingPanel = document.getElementById('room-waiting-panel');
    this.spectatorBanner = document.getElementById('spectator-banner');
    this.roomChatPopover = document.getElementById('room-chat-popover');

    this.mode = 'login';
    this.selectedAvatar = 'hero';
    this.rooms = [];
    this.currentRoom = null;
    this.pendingDealPayload = null;
    this.pendingSpectatePayload = null;
    this.pendingShowdownPayload = null;

    this.bindAuthEvents();
    this.bindLobbyEvents();
    this.bindWaitingRoomEvents();
    this.bindSpectatorBannerEvents();
    this.bindRoomChatEvents();
    this.bindWsEvents();
  }

  async initStartupFlow() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('offline') === '1') {
      this.hideAllScreens();
      return;
    }

    const restored = await wsClient.tryRestoreSession();
    if (restored && restored.user) {
      this.renderUserHeader(restored.user);
      this.showLobbyScreen();
      wsClient.connect();
    } else {
      const savedName = wsClient.getSavedUsername();
      if (savedName) {
        document.getElementById('auth-username').value = savedName;
      }
      this.showAuthScreen();
    }
  }

  showAuthScreen() {
    this.authScreen.classList.add('active');
    this.lobbyScreen.classList.remove('active');
    this.waitingPanel.classList.remove('visible');
    this.spectatorBanner.classList.remove('visible');
    this.roomChatPopover.classList.remove('open');
    this.onScreenChange?.();
  }

  showLobbyScreen() {
    this.authScreen.classList.remove('active');
    this.lobbyScreen.classList.add('active');
    this.waitingPanel.classList.remove('visible');
    this.spectatorBanner.classList.remove('visible');
    this.roomChatPopover.classList.remove('open');
    this.onScreenChange?.();
  }

  hideAllScreens() {
    this.authScreen.classList.remove('active');
    this.lobbyScreen.classList.remove('active');
    this.onScreenChange?.();
  }

  bindAuthEvents() {
    const tabLogin = document.getElementById('tab-login');
    const tabRegister = document.getElementById('tab-register');
    const extraFields = document.getElementById('register-extra-fields');
    const submitBtn = document.getElementById('auth-submit-btn');
    const guestBtn = document.getElementById('auth-guest-btn');
    const offlineBtn = document.getElementById('auth-offline-btn');
    const passwordInput = document.getElementById('auth-password');
    const errEl = document.getElementById('auth-error');

    const setBusy = (busy) => {
      for (const btn of [submitBtn, guestBtn, offlineBtn, tabLogin, tabRegister]) {
        btn.disabled = busy;
      }
    };

    const switchTab = (nextMode) => {
      soundFX.playCardClick();
      this.mode = nextMode;
      errEl.textContent = '';
      const registering = nextMode === 'register';
      tabLogin.classList.toggle('active', !registering);
      tabRegister.classList.toggle('active', registering);
      tabLogin.setAttribute('aria-pressed', String(!registering));
      tabRegister.setAttribute('aria-pressed', String(registering));
      extraFields.style.display = registering ? 'flex' : 'none';
      passwordInput.autocomplete = registering ? 'new-password' : 'current-password';
      submitBtn.textContent = registering ? '注册并进入茶楼' : '进入茶楼大厅';
    };

    tabLogin.addEventListener('click', () => switchTab('login'));
    tabRegister.addEventListener('click', () => switchTab('register'));

    const avatars = document.querySelectorAll('#auth-avatar-picker .avatar-option');
    avatars.forEach((opt) => {
      opt.addEventListener('click', () => {
        soundFX.playCardClick();
        avatars.forEach((avatar) => {
          avatar.classList.toggle('selected', avatar === opt);
          avatar.setAttribute('aria-pressed', String(avatar === opt));
        });
        this.selectedAvatar = opt.dataset.avatar;
      });
    });

    document.getElementById('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.textContent = '';
      const username = document.getElementById('auth-username').value.trim();
      const password = passwordInput.value;
      const nickname = document.getElementById('auth-nickname').value.trim();

      try {
        setBusy(true);
        let user;
        if (this.mode === 'login') {
          user = await wsClient.login(username, password);
        } else {
          user = await wsClient.register({
            username,
            password,
            nickname: nickname || username,
            avatarId: this.selectedAvatar
          });
        }
        soundFX.playWinGuzheng();
        this.renderUserHeader(user);
        this.showLobbyScreen();
      } catch (err) {
        soundFX.playErrorBuzz();
        errEl.textContent = err.message;
      } finally {
        setBusy(false);
      }
    });

    guestBtn.addEventListener('click', async () => {
      errEl.textContent = '';
      try {
        setBusy(true);
        const user = await wsClient.guestLogin({ avatarId: this.selectedAvatar });
        soundFX.playCardPlace();
        this.renderUserHeader(user);
        this.showLobbyScreen();
      } catch (err) {
        errEl.textContent = err.message;
      } finally {
        setBusy(false);
      }
    });

    offlineBtn.addEventListener('click', async () => {
      soundFX.playCardPlace();
      if (!this.getScene()) {
        const label = offlineBtn.textContent;
        setBusy(true);
        offlineBtn.textContent = '牌桌加载中…';
        await new Promise((resolve) => window.addEventListener('shisanshui-ready', resolve, { once: true }));
        offlineBtn.textContent = label;
        setBusy(false);
      }
      this.hideAllScreens();
      this.getScene().enterOfflineMode();
    });

    document.getElementById('auth-feedback-btn')?.addEventListener('click', () => {
      soundFX.playCardClick();
      this.overlay.openFeedbackModal('submit');
    });
  }

  bindLobbyEvents() {
    document.getElementById('lobby-ranked-btn')?.addEventListener('click', () => {
      soundFX.playWinGuzheng();
      this.overlay.openRankedModal('overview');
    });

    document.getElementById('lobby-user-rank')?.addEventListener('click', () => {
      soundFX.playCardClick();
      this.overlay.openRankedModal('overview');
    });

    document.getElementById('lobby-create-modal-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      this.openCreateRoomModal(false);
    });

    document.getElementById('lobby-quick-match-btn').addEventListener('click', () => {
      soundFX.playCardPlace();
      wsClient.send('QUICK_MATCH', {});
    });

    document.getElementById('lobby-refresh-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      wsClient.send('GET_LOBBY', {});
    });

    document.getElementById('lobby-achievements-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      this.overlay.openAchievementsModal('all');
    });

    document.getElementById('lobby-feedback-btn')?.addEventListener('click', () => {
      soundFX.playCardClick();
      this.overlay.openFeedbackModal('submit');
    });

    document.getElementById('lobby-gallery-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      this.overlay.openAssetGalleryModal();
    });

    document.getElementById('lobby-rules-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      this.overlay.openRulesModal();
    });

    document.getElementById('lobby-logout-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      wsClient.logout();
      this.showAuthScreen();
    });

    document.getElementById('lobby-avatar-wrap').addEventListener('click', () => {
      soundFX.playCardClick();
      this.openProfileSwitchModal();
    });

    document.getElementById('join-by-code-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = document.getElementById('join-room-code-input').value.trim();
      if (!code) return;
      const targetRoom = this.rooms.find((r) => r.id === code);
      if (targetRoom && targetRoom.hasPassword) {
        this.openPasswordJoinModal(code, targetRoom.name, false);
      } else {
        soundFX.playCardPlace();
        wsClient.send('JOIN_ROOM', { roomId: code });
      }
    });

    document.getElementById('lobby-chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('lobby-chat-input');
      const text = input.value.trim();
      if (!text) return;
      wsClient.send('LOBBY_CHAT', { text });
      input.value = '';
    });
  }

  openCreateRoomModal(defaultRanked = false) {
    const nick = wsClient.user?.nickname || '榕城';
    const defaultName = defaultRanked ? `${nick}的排位赛` : `${nick}的雅间`;
    this.overlay.open({
      title: defaultRanked ? '⚔️ 创建排位赛雅间（计段位·禁AI·禁自动理牌）' : '🏮 创建福州十三水茶桌雅间',
      bodyHtml: `
        <div style="display:flex;flex-direction:column;gap:14px;">
          <div class="gf-field">
            <label>赛事类型</label>
            <select id="cr-match-type" class="gf-select">
              <option value="casual" ${defaultRanked ? '' : 'selected'}>🏮 普通娱乐房（可邀 AI 陪练 · 不计段位）</option>
              <option value="ranked" ${defaultRanked ? 'selected' : ''}>⚔️ 排位赛（计段位积分 · 严禁AI · 强制禁自动理牌）</option>
            </select>
          </div>
          <div id="cr-ranked-notice" class="rank-rules-box" style="display:${defaultRanked ? 'block' : 'none'};margin-bottom:0;">
            ⚔️ <strong>排位赛竞技铁律：</strong> 本房间仅限真实玩家同台切磋，<strong>严禁添加 AI 陪练</strong>，且<strong>强制锁定禁用自动理牌</strong>，每局结束后实时结算段位积分（RP）并计入全服段位榜！
          </div>
          <div class="gf-field">
            <label>雅间名称</label>
            <input id="cr-name" class="gf-input" type="text" maxlength="18" value="${this.escapeHtml(defaultName)}" />
          </div>
          <div class="gf-field">
            <label>房间模式与牌库规则</label>
            <select id="cr-mode" class="gf-select">
              <option value="classic4">🏮 经典四人场（2~4人 · 标准52张 · 经典规则）</option>
              <option value="ext8">🔥 4~8人扩展场（最多8人 · 加色五同 · 5~8人仅六对半报到）</option>
            </select>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div class="gf-field">
              <label>自动理牌权限</label>
              <select id="cr-auto-arrange" class="gf-select" ${defaultRanked ? 'disabled' : ''}>
                <option value="disabled" selected>🚫 禁用自动理牌（默认 · 纯手动）</option>
                <option value="enabled">✅ 允许自动理牌（开启AI辅助）</option>
              </select>
            </div>
            <div class="gf-field">
              <label>每局理牌限时（最长5分钟）</label>
              <select id="cr-arrange-sec" class="gf-select">
                <option value="300" selected>5 分钟（300秒 · 最长标准）</option>
                <option value="180">3 分钟（180秒）</option>
                <option value="120">2 分钟（120秒）</option>
                <option value="60">1 分钟（60秒快节奏）</option>
              </select>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div class="gf-field">
              <label>牌局总局数</label>
              <select id="cr-rounds" class="gf-select">
                <option value="5">5 局（快速茶叙）</option>
                <option value="10" selected>10 局（经典标准）</option>
                <option value="20">20 局（酣战长局）</option>
              </select>
            </div>
            <div class="gf-field">
              <label>每水底注（茶资）</label>
              <select id="cr-stake" class="gf-select">
                <option value="500">500 金币 / 水</option>
                <option value="1000" selected>1,000 金币 / 水</option>
                <option value="5000">5,000 金币 / 水</option>
              </select>
            </div>
          </div>
          <div class="gf-field">
            <label>私密房密码（留空则为公开房，支持好友入座与旁观）</label>
            <input id="cr-pass" class="gf-input" type="text" maxlength="12" placeholder="选填：如 8888" />
          </div>
        </div>
      `,
      footerButtons: [
        { label: '取消', primary: false, onClick: () => this.overlay.close() },
        {
          label: defaultRanked ? '⚔️ 创建排位赛房间' : '✨ 立即创建雅间',
          primary: true,
          onClick: () => {
            const isRanked = document.getElementById('cr-match-type').value === 'ranked';
            const name = document.getElementById('cr-name').value.trim();
            const gameMode = document.getElementById('cr-mode').value;
            const disableAutoArrange = isRanked ? true : document.getElementById('cr-auto-arrange').value !== 'enabled';
            const arrangeSeconds = Number(document.getElementById('cr-arrange-sec').value);
            const totalRounds = Number(document.getElementById('cr-rounds').value);
            const baseStake = Number(document.getElementById('cr-stake').value);
            const password = document.getElementById('cr-pass').value.trim();
            this.overlay.close();
            wsClient.send('CREATE_ROOM', {
              name,
              isRanked,
              gameMode,
              disableAutoArrange,
              arrangeSeconds,
              totalRounds,
              baseStake,
              password
            });
          }
        }
      ]
    });

    const typeSel = document.getElementById('cr-match-type');
    const autoSel = document.getElementById('cr-auto-arrange');
    const noticeEl = document.getElementById('cr-ranked-notice');
    const nameInput = document.getElementById('cr-name');
    typeSel?.addEventListener('change', () => {
      const ranked = typeSel.value === 'ranked';
      if (noticeEl) noticeEl.style.display = ranked ? 'block' : 'none';
      if (autoSel) {
        if (ranked) {
          autoSel.value = 'disabled';
          autoSel.disabled = true;
        } else {
          autoSel.disabled = false;
        }
      }
      if (nameInput && (nameInput.value === `${nick}的雅间` || nameInput.value === `${nick}的排位赛`)) {
        nameInput.value = ranked ? `${nick}的排位赛` : `${nick}的雅间`;
      }
    });
  }

  openPasswordJoinModal(roomId, roomName, asSpectator = false) {
    this.overlay.open({
      title: `🔒 输入密码进入「${roomName}」`,
      bodyHtml: `
        <div class="gf-field">
          <label>雅间密码（房号 ${roomId}）</label>
          <input id="join-pwd-field" class="gf-input" type="password" placeholder="请输入房主设置的雅间密码" />
        </div>
      `,
      footerButtons: [
        { label: '取消', primary: false, onClick: () => this.overlay.close() },
        {
          label: asSpectator ? '👁 进入观战' : '确认进入',
          primary: true,
          onClick: () => {
            const password = document.getElementById('join-pwd-field').value;
            this.overlay.close();
            wsClient.send('JOIN_ROOM', { roomId, password, asSpectator });
          }
        }
      ]
    });
  }

  openProfileSwitchModal() {
    const u = wsClient.user;
    if (!u) return;
    this.overlay.open({
      title: '👤 角色形象与茶客名片设置',
      bodyHtml: `
        <div style="display:flex;flex-direction:column;gap:14px;">
          <div class="gf-field">
            <label>修改牌桌昵称</label>
            <input id="prof-nick" class="gf-input" type="text" maxlength="12" value="${u.nickname}" />
          </div>
          <div class="gf-field">
            <label>切换国风角色立绘形象</label>
            <div id="prof-avatar-grid" class="avatar-picker">
              ${[
                ['hero', '闽江少侠'],
                ['sanfang', '三坊七巷'],
                ['ajie', '榕城阿杰'],
                ['laolin', '马尾老林']
              ]
                .map(
                  ([id, label]) => `
                <div class="avatar-option ${u.avatarId === id ? 'selected' : ''}" data-avatar="${id}">
                  <img src="assets/avatars/avatar_${id}.webp" alt="${label}" />
                  <span>${label}</span>
                </div>`
                )
                .join('')}
            </div>
          </div>
        </div>
      `,
      footerButtons: [
        ...(u.coins < 50000
          ? [
              {
                label: '🎁 免费领取 100,000 茶资补给',
                primary: false,
                onClick: async () => {
                  const updated = await wsClient.updateProfile({ claimRelief: true });
                  this.renderUserHeader(updated);
                  this.overlay.close();
                }
              }
            ]
          : []),
        {
          label: '保存名片',
          primary: true,
          onClick: async () => {
            const selEl = document.querySelector('#prof-avatar-grid .avatar-option.selected');
            const avatarId = selEl ? selEl.dataset.avatar : u.avatarId;
            const nickname = document.getElementById('prof-nick').value.trim();
            const updated = await wsClient.updateProfile({ nickname, avatarId });
            this.renderUserHeader(updated);
            this.overlay.close();
          }
        }
      ]
    });

    document.querySelectorAll('#prof-avatar-grid .avatar-option').forEach((opt) => {
      opt.addEventListener('click', () => {
        document.querySelectorAll('#prof-avatar-grid .avatar-option').forEach((o) => o.classList.remove('selected'));
        opt.classList.add('selected');
      });
    });
  }

  bindWaitingRoomEvents() {
    document.getElementById('wait-spectate-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      wsClient.send('SWITCH_TO_SPECTATOR', {});
    });

    document.getElementById('wait-copy-code-btn').addEventListener('click', () => {
      if (!this.currentRoom) return;
      soundFX.playCardClick();
      navigator.clipboard?.writeText(this.currentRoom.id).catch(() => {});
      this.getScene()?.showCenterToast(`已复制 6 位房号：${this.currentRoom.id}`, '#9BF5B4');
    });

    document.getElementById('wait-leave-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      wsClient.send('LEAVE_ROOM', {});
    });

    document.getElementById('wait-add-bot-btn').addEventListener('click', () => {
      soundFX.playCardPlace();
      wsClient.send('ADD_BOT', {});
    });

    document.getElementById('wait-fill-bots-btn')?.addEventListener('click', () => {
      soundFX.playWinGuzheng();
      wsClient.send('FILL_BOTS', {});
    });

    document.getElementById('wait-ready-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      wsClient.send('TOGGLE_READY', {});
    });

    document.getElementById('wait-start-btn').addEventListener('click', () => {
      soundFX.playWinGuzheng();
      wsClient.send('START_GAME', {});
    });
  }

  bindSpectatorBannerEvents() {
    document.getElementById('spec-sit-btn').addEventListener('click', () => {
      soundFX.playCardPlace();
      wsClient.send('TAKE_SEAT', {});
    });

    document.getElementById('spec-leave-btn').addEventListener('click', () => {
      soundFX.playCardClick();
      wsClient.send('LEAVE_ROOM', {});
    });
  }

  bindRoomChatEvents() {
    document.getElementById('room-chat-close').addEventListener('click', () => {
      this.roomChatPopover.classList.remove('open');
    });

    document.querySelectorAll('#room-chat-popover .quick-phrase-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        soundFX.playCardClick();
        const text = btn.dataset.text;
        const emote = btn.dataset.emote;
        if (this.getScene()?.isMultiplayer) {
          wsClient.send('ROOM_CHAT', { text, emote });
        } else {
          this.getScene()?.displaySeatChatBubble('bottom', '我', text, emote);
        }
        this.roomChatPopover.classList.remove('open');
      });
    });

    document.getElementById('room-chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('room-chat-input');
      const text = input.value.trim();
      if (!text) return;
      if (this.getScene()?.isMultiplayer) {
        wsClient.send('ROOM_CHAT', { text, emote: 'happy' });
      } else {
        this.getScene()?.displaySeatChatBubble('bottom', '我', text, 'happy');
      }
      input.value = '';
      this.roomChatPopover.classList.remove('open');
    });
  }

  toggleRoomChatPopover() {
    this.roomChatPopover.classList.toggle('open');
  }

  isUserSpectating(room) {
    const myId = wsClient.user?.id;
    if (!room || !myId) return false;
    return !room.seats.some((s) => s && s.userId === myId);
  }

  updateSpectatorBanner(room) {
    if (!room || !this.isUserSpectating(room)) {
      this.spectatorBanner.classList.remove('visible');
      return;
    }
    this.spectatorBanner.classList.add('visible');
    const specCnt = room.spectators?.length || 1;
    const isBroke = (wsClient.user?.coins ?? 1) <= 0;
    const hasOpenSeat = room.phase !== 'arranging' && room.seats.some((s) => s === null);
    const phaseText =
      room.phase === 'arranging'
        ? `第 ${room.roundCurrent}/${room.totalRounds} 局理牌中（亮牌后同步开奖）`
        : room.phase === 'settled'
        ? `第 ${room.roundCurrent}/${room.totalRounds} 局比牌结束`
        : '候场阶段';

    document.getElementById('spectator-status-txt').textContent = isBroke
      ? `👁 观战模式 (${specCnt}人旁观 · 筹码已输光仅可观战) · ${phaseText}`
      : `👁 观战模式 (${specCnt}人旁观) · ${phaseText}`;
    document.getElementById('spec-sit-btn').style.display = hasOpenSeat && !isBroke ? 'inline-block' : 'none';
  }

  bindWsEvents() {
    wsClient.on('WS_STATUS', ({ connected, latencyMs }) => {
      const pill = document.getElementById('lobby-ws-pill');
      if (connected) {
        pill.className = 'ws-pill';
        pill.textContent = `● 实时在线 · ${latencyMs}ms`;
      } else {
        pill.className = 'ws-pill offline';
        pill.textContent = '○ 重连茶楼中…';
      }
      this.getScene()?.updateNetworkIndicator(connected, latencyMs);
    });

    wsClient.on('WELCOME', (payload) => {
      this.renderUserHeader(payload.user);
      document.getElementById('lobby-online-count').textContent = String(payload.onlineCount || 1);
      this.rooms = payload.rooms || [];
      this.renderRoomsGrid();
      this.renderLobbyChats(payload.lobbyChats || []);

      if (payload.activeRoom) {
        this.enterRoomView(payload.activeRoom);
      }
    });

    wsClient.on('LOBBY_UPDATE', ({ onlineCount, rooms }) => {
      document.getElementById('lobby-online-count').textContent = String(onlineCount || 1);
      this.rooms = rooms || [];
      this.renderRoomsGrid();
    });

    wsClient.on('LOBBY_CHAT_MSG', (msg) => this.appendLobbyChat(msg));

    wsClient.on('ROOM_JOINED', ({ room }) => {
      soundFX.playCardPlace();
      this.enterRoomView(room);
    });

    wsClient.on('ROOM_STATE', ({ room }) => {
      this.currentRoom = room;
      this.renderWaitingPanel(room);
      this.updateSpectatorBanner(room);
      this.getScene()?.syncMultiplayerRoomState(room, wsClient.user?.id);
    });

    wsClient.on('ROOM_LEFT', ({ user, rooms }) => {
      this.currentRoom = null;
      this.pendingDealPayload = null;
      this.pendingSpectatePayload = null;
      this.pendingShowdownPayload = null;
      this.waitingPanel.classList.remove('visible');
      this.spectatorBanner.classList.remove('visible');
      this.overlay.close();
      if (user) this.renderUserHeader(user);
      if (rooms) {
        this.rooms = rooms;
        this.renderRoomsGrid();
      }
      this.showLobbyScreen();
    });

    wsClient.on('ROOM_KICKED', ({ message, user, rooms }) => {
      soundFX.playErrorBuzz();
      this.currentRoom = null;
      this.pendingDealPayload = null;
      this.pendingSpectatePayload = null;
      this.pendingShowdownPayload = null;
      this.waitingPanel.classList.remove('visible');
      this.spectatorBanner.classList.remove('visible');
      if (user) {
        wsClient.user = user;
        this.renderUserHeader(user);
      }
      if (rooms) {
        this.rooms = rooms;
        this.renderRoomsGrid();
      }
      this.showLobbyScreen();
      this.overlay.open({
        title: '🚪 已离开雅间',
        bodyHtml: `<p style="font-size:16px;">${this.escapeHtml(message || '您已被房主请出雅间')}</p>`,
        footerButtons: [{ label: '返回大厅', primary: true, onClick: () => this.overlay.close() }]
      });
    });

    wsClient.on('PLAYERS_MOVED_TO_SPECTATOR', ({ players }) => {
      if (!Array.isArray(players) || players.length === 0) return;
      const myId = wsClient.user?.id;
      const meMoved = players.some((p) => p.userId === myId);
      if (meMoved && wsClient.user) {
        wsClient.user.coins = 0;
        this.renderUserHeader(wsClient.user);
        this.updateSpectatorBanner(this.currentRoom);
        this.renderWaitingPanel(this.currentRoom);
        soundFX.playErrorBuzz();
        this.getScene()?.showCenterToast('💸 您的场上筹码已输光，不能继续参战，已自动转为观战！', '#FFB3A7');
      } else {
        const names = players.map((p) => `「${p.nickname}」`).join('、');
        this.getScene()?.showCenterToast(`💸 ${names} 筹码已输光，自动转为观战！`, '#FFD580');
      }
    });

    wsClient.on('DEAL_CARDS', (dealPayload) => {
      this.pendingDealPayload = dealPayload;
      this.pendingSpectatePayload = null;
      this.pendingShowdownPayload = null;
      this.waitingPanel.classList.remove('visible');
      this.spectatorBanner.classList.remove('visible');
      this.overlay.close();
      this.hideAllScreens();
      const scene = this.getScene();
      if (scene) {
        scene.receiveMultiplayerDeal(dealPayload, this.currentRoom, wsClient.user?.id);
        this.pendingDealPayload = null;
      }
    });

    wsClient.on('SPECTATE_ROUND', (specPayload) => {
      this.pendingSpectatePayload = specPayload;
      this.pendingDealPayload = null;
      this.pendingShowdownPayload = null;
      this.waitingPanel.classList.remove('visible');
      this.overlay.close();
      this.hideAllScreens();
      this.updateSpectatorBanner(this.currentRoom);
      const scene = this.getScene();
      if (scene) {
        scene.receiveSpectatorRound(specPayload, this.currentRoom, wsClient.user?.id);
        this.pendingSpectatePayload = null;
      }
    });

    wsClient.on('ROUND_SHOWDOWN', (showdownPayload) => {
      this.pendingDealPayload = null;
      this.pendingSpectatePayload = null;
      this.pendingShowdownPayload = showdownPayload;
      this.waitingPanel.classList.remove('visible');
      this.updateSpectatorBanner(this.currentRoom);
      const mySnap = showdownPayload.seatsSnapshot?.find((s) => s && s.userId === wsClient.user?.id);
      if (mySnap && wsClient.user) {
        wsClient.user.coins = mySnap.coins;
        this.renderUserHeader(wsClient.user);
      }
      const scene = this.getScene();
      if (scene) {
        scene.receiveMultiplayerShowdown(showdownPayload, wsClient.user?.id);
        this.pendingShowdownPayload = null;
      }
    });

    wsClient.on('ROOM_CHAT_MSG', (chatPayload) => {
      this.getScene()?.receiveMultiplayerChat(chatPayload, wsClient.user?.id);
    });

    wsClient.on('PLAYER_SURRENDERED', (surrPayload) => {
      this.getScene()?.receivePlayerSurrendered(surrPayload);
    });

    wsClient.on('USER_UPDATED', (u) => {
      if (u) {
        this.renderUserHeader(u);
        this.updateSpectatorBanner(this.currentRoom);
        this.renderWaitingPanel(this.currentRoom);
      }
    });

    wsClient.on('USER_SYNC', ({ user }) => {
      if (user) {
        wsClient.user = user;
        this.renderUserHeader(user);
      }
    });

    wsClient.on('ACHIEVEMENT_UNLOCKED', ({ unlocked, user }) => {
      if (user) {
        wsClient.user = user;
        this.renderUserHeader(user);
      }
      if (Array.isArray(unlocked) && unlocked.length > 0) {
        this.overlay.showAchievementUnlockedToasts(unlocked);
      }
    });

    wsClient.on('ERROR_MSG', ({ message }) => {
      soundFX.playErrorBuzz();
      this.getScene()?.handleServerActionError(message);
      if (this.lobbyScreen.classList.contains('active')) {
        this.overlay.open({
          title: '⚠ 茶楼提示',
          bodyHtml: `<p style="font-size:16px;">${this.escapeHtml(message)}</p>`,
          footerButtons: [{ label: '知道了', primary: true, onClick: () => this.overlay.close() }]
        });
      } else {
        this.getScene()?.showCenterToast(message, '#FF8B80');
      }
    });
  }

  enterRoomView(room) {
    this.currentRoom = room;
    this.hideAllScreens();
    this.renderWaitingPanel(room);
    this.updateSpectatorBanner(room);
    const scene = this.getScene();
    if (scene) {
      scene.enterMultiplayerRoom(room, wsClient.user?.id);
    }
  }

  renderUserHeader(user) {
    if (!user) return;
    document.getElementById('lobby-user-avatar').src = `assets/avatars/avatar_${user.avatarId || 'hero'}.webp`;
    document.getElementById('lobby-user-nickname').textContent = user.nickname;
    document.getElementById('lobby-user-coins').textContent = Number(user.coins || 0).toLocaleString();
    document.getElementById('lobby-user-stats').textContent = `${user.wins || 0}胜 / ${user.gamesPlayed || 0}局`;

    const rankEl = document.getElementById('lobby-user-rank');
    if (rankEl && user.rankInfo) {
      rankEl.textContent = `${user.rankInfo.badge} ${user.rankInfo.name} · ${user.rankInfo.rp}分`;
      rankEl.style.color = user.rankInfo.color || '#e0a57a';
      rankEl.style.borderColor = user.rankInfo.border || 'rgba(212, 149, 106, 0.65)';
      rankEl.style.background = user.rankInfo.bg || 'rgba(180, 112, 66, 0.22)';
    }

    const titleEl = document.getElementById('lobby-user-title');
    if (titleEl && user.achievementTitle) {
      titleEl.textContent = `${user.achievementTitle.badge} ${user.achievementTitle.title}`;
      titleEl.style.color = user.achievementTitle.color || '#f7d788';
    }

    const curseWrap = document.getElementById('lobby-avatar-wrap');
    const curseEl = document.getElementById('lobby-avatar-curse');
    const ct = user.activeCurseTitle && user.activeCurseTitle.expiresAt > Date.now() ? user.activeCurseTitle : null;
    if (curseWrap && curseEl) {
      curseWrap.classList.toggle('has-curse', Boolean(ct));
      curseEl.classList.toggle('visible', Boolean(ct));
      if (ct) {
        curseEl.textContent = `${ct.badge} ${ct.title}`;
        curseWrap.title = `☠️ 负向厄运称号强制悬挂中（剩余 ${ct.remainingText || '7天'}，可被新负向称号替代）`;
      } else {
        curseEl.textContent = '';
        curseWrap.title = '点击修改昵称或切换形象';
      }
    }

    const badgeEl = document.getElementById('lobby-ach-badge');
    const unclaimed = Number(user.unclaimedAchievementCount || 0);
    if (badgeEl) {
      badgeEl.textContent = unclaimed > 9 ? '9+' : String(unclaimed);
      badgeEl.classList.toggle('visible', unclaimed > 0);
    }
    this.getScene()?.updateAchievementHudBadge?.();
  }

  renderRoomsGrid() {
    const grid = document.getElementById('lobby-rooms-grid');
    if (!this.rooms.length) {
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:50px 20px;color:var(--text-muted);">当前暂无茶桌，点击「创建房间」开启第一局吧！</div>`;
      return;
    }

    grid.innerHTML = this.rooms
      .map((r) => {
        const maxP = r.maxPlayers || 4;
        const isExt8 = r.gameMode === 'ext8' || maxP > 4;
        const isRanked = Boolean(r.isRanked);
        const isWaiting = r.phase === 'waiting' && r.playerCount < maxP;
        const statusLabel =
          r.phase === 'waiting'
            ? `候场中 ${r.playerCount}/${maxP}`
            : `第 ${r.roundCurrent}/${r.totalRounds} 局对战中`;
        const modeTag = isExt8 ? '8人五同' : '经典4人';
        const autoTag = isRanked ? '禁AI · 禁自动' : r.disableAutoArrange !== false ? '禁自动理牌' : '可自动理牌';
        const specBadge = r.spectatorCount > 0 ? ` · ${r.spectatorCount}人观战` : '';
        const lockIcon = r.hasPassword ? '🔒 ' : '';
        const rankedBadge = isRanked ? `<span class="room-ranked-badge">⚔️ 排位赛</span>` : '';

        return `
          <div class="room-card ${isRanked ? 'ranked' : ''}" data-room-id="${r.id}" data-has-pwd="${r.hasPassword ? '1' : '0'}" data-room-name="${this.escapeHtml(r.name)}">
            <div class="room-card-top">
              <div class="room-title">${rankedBadge}${lockIcon}${this.escapeHtml(r.name)}</div>
              <span class="room-code-badge">#${r.id}</span>
            </div>
            <div class="room-visual-row">
              <img class="table-thumb" src="assets/standalone/room_table_icon.webp" alt="茶桌" />
              <div class="room-meta-list">
                <div>房主 ${this.escapeHtml(r.hostNickname)}</div>
                <div>${modeTag} · ${autoTag}</div>
                <div>${r.totalRounds} 局 · ${r.baseStake.toLocaleString()}/水${specBadge}</div>
              </div>
            </div>
            <div class="room-card-foot">
              <span class="status-dot ${r.phase === 'waiting' ? 'waiting' : 'playing'}">${statusLabel}</span>
              <div class="room-card-actions">
                <button class="gf-btn card-spectate-btn" data-room-id="${r.id}">观战</button>
                ${
                  isWaiting
                    ? `<button class="gf-btn ${isRanked ? 'ranked' : 'primary'} card-join-btn" data-room-id="${r.id}">${isRanked ? '应战' : '入座'}</button>`
                    : ''
                }
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    grid.querySelectorAll('.room-card').forEach((card) => {
      const rid = card.dataset.roomId;
      const hasPwd = card.dataset.hasPwd === '1';
      const rName = card.dataset.roomName;

      card.querySelector('.card-spectate-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        soundFX.playCardClick();
        if (hasPwd) this.openPasswordJoinModal(rid, rName, true);
        else wsClient.send('SPECTATE_ROOM', { roomId: rid });
      });

      card.addEventListener('click', () => {
        soundFX.playCardClick();
        if (hasPwd) this.openPasswordJoinModal(rid, rName, false);
        else wsClient.send('JOIN_ROOM', { roomId: rid });
      });
    });
  }

  renderLobbyChats(list) {
    const box = document.getElementById('lobby-chat-log');
    box.innerHTML = '';
    list.forEach((m) => this.appendLobbyChat(m));
  }

  appendLobbyChat(m) {
    const box = document.getElementById('lobby-chat-log');
    const div = document.createElement('div');
    div.className = 'chat-line';
    div.innerHTML = `<strong>${this.escapeHtml(m.nickname)}：</strong><span>${this.escapeHtml(m.text)}</span>`;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  renderWaitingPanel(room) {
    if (!room || room.phase !== 'waiting') {
      this.waitingPanel.classList.remove('visible');
      return;
    }

    this.waitingPanel.classList.add('visible');
    const isExt8 = room.gameMode === 'ext8' || room.seats.length > 4;
    const isRanked = Boolean(room.isRanked);
    const modeLabel = isExt8 ? '🔥 4~8人扩展场(加色五同)' : '🏮 经典四人场';
    const autoLabel = isRanked
      ? '⚔️ 排位铁律：禁AI · 禁自动理牌'
      : room.disableAutoArrange !== false
      ? '🚫 禁用自动理牌'
      : '✅ 允许自动理牌';
    const secLabel = `${room.arrangeSeconds || 300}秒限时`;
    const specCount = room.spectators?.length || 0;
    const specTxt = specCount > 0 ? `  ·  👁 ${specCount}人旁观` : '';
    document.getElementById('wait-room-title').textContent = isRanked ? `⚔️ [排位赛] ${room.name}` : `🏮 ${room.name}`;
    document.getElementById('wait-room-sub').textContent = `房号：${room.id}  ·  ${modeLabel}  ·  ${autoLabel}  ·  ${secLabel}  ·  底注 ${room.baseStake.toLocaleString()}/水${specTxt}`;

    const myId = wsClient.user?.id;
    const isHost = room.hostId === myId;
    const mySeat = room.seats.find((s) => s && s.userId === myId);
    const isSpectator = !mySeat;
    const isBroke = (wsClient.user?.coins ?? 1) <= 0;

    document.getElementById('wait-spectate-btn').style.display = mySeat ? 'inline-block' : 'none';

    const seatLabels =
      room.seats.length > 4
        ? ['1号座', '2号座', '3号座', '4号座', '5号座', '6号座', '7号座', '8号座']
        : ['东座 (1号)', '南座 (2号)', '西座 (3号)', '北座 (4号)'];
    const seatsGrid = document.getElementById('waiting-seats-grid');
    seatsGrid.classList.toggle('eight-seats', room.seats.length > 4);
    seatsGrid.innerHTML = room.seats
      .map((s, idx) => {
        if (!s) {
          let emptyAction = `<span style="font-size:11px;color:#8e7c62;">${isRanked ? '⚔️ 等待真实牌友入座…' : '等待牌友加入…'}</span>`;
          if (isSpectator) {
            emptyAction = isBroke
              ? `<span style="font-size:11px;color:#ff9e93;">💸 筹码已输光 · 仅可观战</span>`
              : `<button class="gf-btn primary wait-sit-here-btn" data-seat="${idx}" style="padding:4px 12px;font-size:12px;margin-top:4px;">🪑 点击坐下</button>`;
          } else if (isHost && !isRanked) {
            emptyAction = `<button class="gf-btn wait-slot-bot-btn" data-seat="${idx}" style="padding:4px 10px;font-size:12px;margin-top:4px;">+ 邀AI陪练</button>`;
          }
          return `
            <div class="waiting-seat-card">
              <div style="font-size:24px;opacity:0.45;">🪑</div>
              <div style="font-size:12px;color:var(--text-muted);">${seatLabels[idx]} · 空位</div>
              ${emptyAction}
            </div>
          `;
        }

        const isSeatHost = s.userId === room.hostId;
        const hostCrown = isSeatHost ? '👑 ' : '';
        const statusTxt = isSeatHost ? '✔ 房主已准备' : s.ready ? '✔ 已准备' : '⏳ 未准备';
        const statusColor = isSeatHost || s.ready ? '#9ef2b8' : '#ffd480';
        const seatRankHtml =
          s.rank && !s.isBot
            ? `<div style="font-size:11px;color:${s.rank.rankColor || '#ffd966'};font-weight:700;">${s.rank.rankBadge} ${this.escapeHtml(s.rank.rankName)} · ${s.rank.rankRp}分</div>`
            : '';

        let kickActionHtml = '';
        if (isHost && !isSeatHost) {
          kickActionHtml = `<button class="gf-btn danger wait-kick-seat-btn" data-seat="${idx}" style="padding:3px 10px;font-size:11px;margin-top:2px;">${
            s.isBot ? '移除AI' : '🦵 踢出房间'
          }</button>`;
        }

        const seatCurse = s.curseTitle && s.curseTitle.expiresAt > Date.now() ? s.curseTitle : null;
        const seatCurseTag = seatCurse
          ? `<span class="avatar-curse-tag visible" title="负向称号强制悬挂（剩 ${this.escapeHtml(seatCurse.remainingText || '')}）">${seatCurse.badge} ${this.escapeHtml(seatCurse.title)}</span>`
          : '';

        return `
          <div class="waiting-seat-card occupied">
            <div class="avatar-curse-wrap ${seatCurse ? 'has-curse' : ''}" style="margin-top:${seatCurse ? '8px' : '0'};">
              ${seatCurseTag}
              <img src="assets/avatars/avatar_${s.avatarId || 'hero'}.webp" alt="${this.escapeHtml(s.nickname)}" />
            </div>
            <div style="font-size:13px;font-weight:700;color:var(--gold-bright);">${hostCrown}${this.escapeHtml(s.nickname)}</div>
            ${seatRankHtml}
            <div style="font-size:12px;color:${statusColor};">${statusTxt}</div>
            ${kickActionHtml}
          </div>
        `;
      })
      .join('');

    seatsGrid.querySelectorAll('.wait-sit-here-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        soundFX.playCardPlace();
        wsClient.send('TAKE_SEAT', { seatIndex: Number(btn.dataset.seat) });
      });
    });
    seatsGrid.querySelectorAll('.wait-slot-bot-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        soundFX.playCardPlace();
        wsClient.send('ADD_BOT', { seatIndex: Number(btn.dataset.seat) });
      });
    });
    seatsGrid.querySelectorAll('.wait-kick-seat-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        soundFX.playCardClick();
        wsClient.send('KICK_PLAYER', { seatIndex: Number(btn.dataset.seat) });
      });
    });

    const addBotBtn = document.getElementById('wait-add-bot-btn');
    const fillBotsBtn = document.getElementById('wait-fill-bots-btn');
    const readyBtn = document.getElementById('wait-ready-btn');
    const startBtn = document.getElementById('wait-start-btn');
    const hintTxt = document.getElementById('wait-hint-txt');
    const hasEmpty = room.seats.some((s) => s === null);
    const seatedCount = room.seatedCount ?? room.seats.filter(Boolean).length;
    const agreedCount = room.agreedCount ?? room.seats.filter((s) => s && (s.userId === room.hostId || s.ready)).length;
    const hasAnyBot = room.seats.some((s) => s && s.isBot);
    const canStartNow = seatedCount >= 2 && agreedCount === seatedCount && (!isRanked || !hasAnyBot);

    hintTxt.innerHTML = isSpectator
      ? isBroke
        ? `<span style="color:#ffb3a7;">💸 您的场上筹码已输光，已自动转为观战（无法入座继续游戏，可旁观或返回大厅补给茶资）</span>`
        : `<span style="color:#9ef2b8;">👁 您当前在观战席（点击空位的「🪑 点击坐下」即可上桌参战）</span>`
      : isRanked
      ? `⚔️ 排位准备进度：<strong style="color:${
          canStartNow ? '#8ef5b0' : '#ffd480'
        };">${agreedCount} / ${seatedCount} 真人已准备</strong>（纯真人禁AI · 强制禁自动理牌 · ≥2人即可开赛）`
      : `准备进度：<strong style="color:${
          canStartNow ? '#8ef5b0' : '#ffd480'
        };">${agreedCount} / ${seatedCount} 人已准备</strong>（≥2人且在座全员准备即可开始）`;

    addBotBtn.style.display = isHost && hasEmpty && !isRanked ? 'inline-block' : 'none';
    if (fillBotsBtn) {
      fillBotsBtn.style.display = isHost && hasEmpty && !isRanked ? 'inline-block' : 'none';
      fillBotsBtn.textContent = `⚡ 补满${room.seats.length}人AI`;
    }
    startBtn.style.display = isHost ? 'inline-block' : 'none';
    if (isHost) {
      startBtn.disabled = !canStartNow;
      startBtn.style.opacity = canStartNow ? '1' : '0.5';
      startBtn.style.cursor = canStartNow ? 'pointer' : 'not-allowed';
      if (isRanked && hasAnyBot) {
        startBtn.textContent = `🚫 排位赛不允许AI`;
      } else if (seatedCount < 2) {
        startBtn.textContent = isRanked
          ? `🔒 排位需≥2名真人 (${seatedCount}/2)`
          : `🔒 至少需2人在座 (${seatedCount}/2)`;
      } else if (!canStartNow) {
        startBtn.textContent = `🔒 等待全员准备 (${agreedCount}/${seatedCount})`;
      } else {
        startBtn.textContent = isRanked ? `⚔️ 开启 ${seatedCount} 人排位赛` : `🔥 开始 ${seatedCount} 人牌局`;
      }
    }

    readyBtn.style.display = !isHost && mySeat ? 'inline-block' : 'none';
    if (mySeat && !isHost) {
      readyBtn.textContent = mySeat.ready ? '✋ 取消准备' : '✔ 准备';
      readyBtn.className = mySeat.ready ? 'gf-btn' : 'gf-btn primary';
    }
  }

  escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
