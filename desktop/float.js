/**
 * 桌面端悬浮窗：
 * - 小图标窗（mikan 图标占位）：悬停展开对话框；左键单击固定/取消固定；双击打开主窗口；可拖动
 * - 对话气泡窗（漫画对话框风格）：底栏 3 个页签「内置下载 / 消息 / 对话」
 *   内置下载：仅展示内置 aria2c 任务进度
 *   消息：下载完成 / 订阅更新 / 应用更新（新消息自动弹出并固定到消息页）
 *   对话：迷你 Agent 对话（同一 ai.js 引擎 / 工具桥 / 人工确认门）
 */
import { BrowserWindow, ipcMain, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { MIKAN_TOOL_LABELS } from '../lib/tool-risk.js';

const ICON_SIZE = 64;
const PAD = 12;
const BUBBLE_W = 348;
const BUBBLE_H = 428;
const PANEL_W = BUBBLE_W + PAD * 2;
const PANEL_H = BUBBLE_H + PAD * 2;
const MAX_MESSAGES = 60;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createFloat({ baseDir, rendererDir, preloadPath, smoke = false, getAria2, service, openMain, showWindowMenu = null }) {
  const posFile = path.join(baseDir, 'float-pos.json');
  const msgFile = path.join(baseDir, 'float-messages.json');
  const state = {
    iconWin: null,
    panelWin: null,
    iconReady: false,
    panelReady: false,
    pinned: false,
    hoverIcon: false,
    hoverPanel: false,
    hideTimer: null,
    tab: 'messages',
    side: 'left',
    tail: 60,
    pos: { x: 0, y: 0 },
    posSaveTimer: null,
    messages: [],
    pendingShow: false,
    pollTimer: null,
    pollBusy: false,
    lastStatuses: new Map(),
    lastUpdateSig: '',
    lastAppUpdateKey: '',
  };

  function loadMessages() {
    try {
      const raw = JSON.parse(fs.readFileSync(msgFile, 'utf8'));
      if (Array.isArray(raw.messages)) state.messages = raw.messages.slice(-MAX_MESSAGES);
    } catch { /* none */ }
  }
  function persistMessages() {
    try {
      fs.mkdirSync(baseDir, { recursive: true });
      fs.writeFileSync(msgFile, JSON.stringify({ messages: state.messages.slice(-MAX_MESSAGES) }, null, 2), 'utf8');
    } catch { /* ignore */ }
  }
  function unreadCount() {
    return state.messages.filter((m) => !m.read).length;
  }
  function loadPos() {
    try {
      const raw = JSON.parse(fs.readFileSync(posFile, 'utf8'));
      if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) state.pos = { x: raw.x, y: raw.y };
    } catch { /* default */ }
  }
  function savePosSoon() {
    if (state.posSaveTimer) return;
    state.posSaveTimer = setTimeout(() => {
      state.posSaveTimer = null;
      try {
        fs.mkdirSync(baseDir, { recursive: true });
        fs.writeFileSync(posFile, JSON.stringify({ x: state.pos.x, y: state.pos.y }), 'utf8');
      } catch { /* ignore */ }
    }, 250);
    state.posSaveTimer.unref?.();
  }
  function sendToPanel(channel, payload) {
    try {
      if (state.panelWin && !state.panelWin.isDestroyed()) state.panelWin.webContents.send(channel, payload);
    } catch { /* ignore */ }
  }
  function sendToIcon(channel, payload) {
    try {
      if (state.iconWin && !state.iconWin.isDestroyed()) state.iconWin.webContents.send(channel, payload);
    } catch { /* ignore */ }
  }
  function sendMessages() {
    sendToPanel('float:messages-updated', { messages: state.messages, unread: unreadCount() });
    sendToIcon('float:unread', { count: unreadCount() });
  }
  function markAllRead() {
    let changed = false;
    for (const m of state.messages) if (!m.read) { m.read = true; changed = true; }
    if (changed) { persistMessages(); sendMessages(); }
  }
  function markRead(id) {
    const m = state.messages.find((x) => x.id === id);
    if (m && !m.read) { m.read = true; persistMessages(); sendMessages(); }
  }

  function clampPos(x, y) {
    const pt = { x: Math.round(x + ICON_SIZE / 2), y: Math.round(y + ICON_SIZE / 2) };
    const disp = screen.getDisplayNearestPoint(pt);
    const wa = disp.workArea;
    return {
      x: Math.max(wa.x, Math.min(Math.round(x), wa.x + wa.width - ICON_SIZE)),
      y: Math.max(wa.y, Math.min(Math.round(y), wa.y + wa.height - ICON_SIZE)),
    };
  }

  function setIconPos(x, y, persist = true) {
    const p = clampPos(x, y);
    state.pos = p;
    if (state.iconWin && !state.iconWin.isDestroyed()) state.iconWin.setPosition(p.x, p.y);
    if (state.panelWin && !state.panelWin.isDestroyed() && state.panelWin.isVisible()) positionPanel();
    if (persist) savePosSoon();
  }

  function positionPanel() {
    if (!state.panelWin || !state.iconWin || state.panelWin.isDestroyed() || state.iconWin.isDestroyed()) return;
    const icon = state.iconWin.getBounds();
    const disp = screen.getDisplayMatching(icon);
    const wa = disp.workArea;
    const iconCx = icon.x + icon.width / 2;
    const iconCy = icon.y + icon.height / 2;
    const rightHalf = iconCx > wa.x + wa.width / 2;
    const lowerHalf = iconCy > wa.y + wa.height / 2;
    // side = 尾巴在气泡的哪一边
    const side = rightHalf ? 'right' : 'left';
    let x = side === 'right' ? (icon.x - 4 - BUBBLE_W - PAD) : (icon.x + icon.width + 4 - PAD);
    let y = lowerHalf ? (icon.y + icon.height + 10 - PAD - BUBBLE_H) : (icon.y - 10 - PAD);
    x = Math.max(wa.x + 4, Math.min(x, wa.x + wa.width - PANEL_W - 4));
    y = Math.max(wa.y + 4, Math.min(y, wa.y + wa.height - PANEL_H - 4));
    let tail = iconCy - (y + PAD);
    tail = Math.max(28, Math.min(BUBBLE_H - 28, Math.round(tail)));
    state.side = side; state.tail = tail;
    state.panelWin.setPosition(Math.round(x), Math.round(y));
    sendToPanel('float:panel-side', { side, tail });
  }

  function showPanel(tab = '', opts = {}) {
    if (!state.panelWin || state.panelWin.isDestroyed()) return;
    if (tab) state.tab = tab;
    if (opts.pin) state.pinned = true;
    if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; }
    if (!state.panelReady) { state.pendingShow = true; return; }
    positionPanel();
    if (!state.panelWin.isVisible()) state.panelWin.showInactive();
    sendToPanel('float:show-panel', { tab: state.tab, pinned: state.pinned });
  }

  function hidePanel() {
    if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; }
    if (state.tab === 'messages') markAllRead();
    state.hoverPanel = false;
    if (state.panelWin && !state.panelWin.isDestroyed() && state.panelWin.isVisible()) state.panelWin.hide();
  }

  function scheduleHide() {
    if (state.pinned) return;
    if (state.hideTimer) clearTimeout(state.hideTimer);
    state.hideTimer = setTimeout(() => {
      state.hideTimer = null;
      if (!state.pinned && !state.hoverIcon && !state.hoverPanel) hidePanel();
    }, 260);
    state.hideTimer.unref?.();
  }

  function addMessage({ type = 'info', title = '', body = '', meta = null }) {
    const m = {
      id: 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
      type, title, body, at: new Date().toISOString(), read: false,
    };
    if (meta) m.meta = meta;
    state.messages.push(m);
    if (state.messages.length > MAX_MESSAGES) state.messages = state.messages.slice(-MAX_MESSAGES);
    persistMessages();
    sendMessages();
    // 新消息：自动弹出消息框，切到「消息」页并固定
    showPanel('messages', { pin: true });
    return m;
  }

  function addUpdates(updates) {
    if (!Array.isArray(updates) || updates.length === 0) return;
    const sig = updates.map((u) => `${u.id || u.title}|${u.count || ''}|${(u.episodes || []).map((e) => e.episode).join(',')}`).join(';');
    if (sig === state.lastUpdateSig) return;
    state.lastUpdateSig = sig;
    const brief = updates.slice(0, 3).map((u) => `${u.title}（新 ${u.count} 集）`).join('、') + (updates.length > 3 ? ' 等' : '');
    addMessage({ type: 'updates', title: '订阅更新', body: `有 ${updates.length} 条订阅更新：${brief}` });
  }

  function addAppUpdate(stateName, version = '') {
    if (stateName !== 'available' && stateName !== 'downloaded') return;
    const key = stateName + ':' + version;
    if (state.lastAppUpdateKey === key) return;
    state.lastAppUpdateKey = key;
    if (stateName === 'available') {
      addMessage({ type: 'app-update', title: '应用更新', body: `发现新版本 v${version || '?'}，正在后台下载…` });
    } else {
      addMessage({ type: 'app-update', title: '应用更新', body: `新版本 v${version || '?'} 已下载，重启追番助手后安装（也可在「设置 → 应用更新」里点「重启并安装更新」）。` });
    }
  }

  async function pollTasks() {
    if (state.pollBusy) return;
    state.pollBusy = true;
    try {
      const mgr = getAria2 ? getAria2() : null;
      if (!mgr || !mgr.engineInfo || !mgr.engineInfo().running) { state.lastStatuses.clear(); return; }
      const cfg = await service.loadConfig();
      if (String(cfg.downloader || '').toLowerCase() !== 'builtin') { state.lastStatuses.clear(); return; }
      const tasks = await mgr.listTasks();
      const seen = new Set();
      for (const t of tasks) {
        seen.add(t.gid);
        const prev = state.lastStatuses.get(t.gid);
        if (prev && prev !== 'complete' && t.rawStatus === 'complete') {
          addMessage({ type: 'download', title: '下载完成', body: t.name || '下载任务已完成', meta: { gid: t.gid, dir: t.dir || '' } });
        }
        state.lastStatuses.set(t.gid, t.rawStatus);
      }
      for (const gid of [...state.lastStatuses.keys()]) if (!seen.has(gid)) state.lastStatuses.delete(gid);
    } catch { /* ignore */ } finally { state.pollBusy = false; }
  }

  function registerIpc() {
    ipcMain.on('float:hover', (_e, payload = {}) => {
      const hover = Boolean(payload.hover);
      if (payload.target === 'panel') {
        state.hoverPanel = hover;
        if (hover) { if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; } }
        else scheduleHide();
      } else {
        state.hoverIcon = hover;
        if (hover) showPanel();
        else scheduleHide();
      }
    });
    ipcMain.on('float:togglePin', () => {
      state.pinned = !state.pinned;
      if (state.pinned) showPanel();
      else if (!state.hoverIcon && !state.hoverPanel) { if (state.hideTimer) clearTimeout(state.hideTimer); state.hideTimer = setTimeout(hidePanel, 60); }
    });
    ipcMain.on('float:openMain', (_e, payload = {}) => {
      state.pinned = false;
      hidePanel();
      try { openMain(payload.tab || 'follow'); } catch { /* ignore */ }
    });
    ipcMain.on('float:setPos', (_e, payload = {}) => {
      const x = Number(payload.x); const y = Number(payload.y);
      if (Number.isFinite(x) && Number.isFinite(y)) setIconPos(x, y);
    });
    ipcMain.handle('float:getPos', () => ({ ok: true, ...state.pos }));
    ipcMain.handle('float:getMessages', () => ({ ok: true, messages: state.messages, unread: unreadCount() }));
    ipcMain.on('float:setTab', (_e, tab) => {
      if (['download', 'messages', 'chat'].includes(tab)) state.tab = tab;
      if (state.tab === 'messages') markAllRead();
    });
    ipcMain.on('float:markAllRead', () => markAllRead());
    ipcMain.on('float:openMessage', (_e, id) => {
      const m = state.messages.find((x) => x.id === id);
      if (!m) return;
      markRead(id);
      const tab = m.type === 'download' ? 'order' : (m.type === 'updates' ? 'follow' : (m.type === 'app-update' ? 'settings' : 'follow'));
      state.pinned = false;
      hidePanel();
      try { openMain(tab); } catch { /* ignore */ }
    });
  }

  function createWindows() {
    loadMessages();
    loadPos();
    const wa = screen.getPrimaryDisplay().workArea;
    let p = clampPos(state.pos.x || (wa.x + wa.width - ICON_SIZE - 24), state.pos.y || (wa.y + wa.height - ICON_SIZE - 96));
    state.pos = p;

    state.iconWin = new BrowserWindow({
      width: ICON_SIZE, height: ICON_SIZE, x: p.x, y: p.y,
      frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
      title: '追番助手悬浮窗',
      webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false },
    });
    try { state.iconWin.setAlwaysOnTop(true, 'floating'); } catch { /* ignore */ }
    state.iconWin.loadFile(path.join(rendererDir, 'float-icon.html'));
    state.iconWin.once('ready-to-show', () => {
      state.iconReady = true;
      sendToIcon('float:unread', { count: unreadCount() });
      if (!smoke && state.iconWin && !state.iconWin.isDestroyed()) state.iconWin.showInactive();
    });
    state.iconWin.on('closed', () => { state.iconWin = null; });

    state.panelWin = new BrowserWindow({
      width: PANEL_W, height: PANEL_H, frame: false, transparent: true, resizable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
      title: '追番助手对话框',
      webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false },
    });
    try { state.panelWin.setAlwaysOnTop(true, 'floating'); } catch { /* ignore */ }
    state.panelWin.loadFile(path.join(rendererDir, 'float.html'));
    state.panelWin.once('ready-to-show', () => {
      state.panelReady = true;
      sendMessages();
      sendToPanel('float:panel-side', { side: state.side, tail: state.tail });
      if (state.pendingShow || state.pinned) {
        state.pendingShow = false;
        showPanel(state.tab, { pin: state.pinned });
      }
    });
    state.panelWin.on('closed', () => { state.panelWin = null; });
    // 悬浮窗右键菜单：与托盘（最小化后）右键菜单同一份模板
    for (const win of [state.iconWin, state.panelWin]) {
      if (!win || typeof showWindowMenu !== 'function') continue;
      win.webContents.on('context-menu', (_event, params) => {
        if (params && params.isEditable) return; // 对话输入框里保留系统文本操作，不弹应用菜单
        try { showWindowMenu(win); } catch { /* ignore */ }
      });
    }
    // 不给窗口加焦点抢占：hover 用 showInactive
    state.panelWin.on('blur', () => {
      // 固定状态下保持显示；非固定且鼠标已不在面板/图标上时隐藏
      if (!state.pinned && !state.hoverIcon && !state.hoverPanel) scheduleHide();
    });
  }

  function startPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(() => { pollTasks(); }, 2000);
    state.pollTimer.unref?.();
  }

  function destroy() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    if (state.hideTimer) clearTimeout(state.hideTimer);
    if (state.posSaveTimer) clearTimeout(state.posSaveTimer);
    try { if (state.panelWin && !state.panelWin.isDestroyed()) state.panelWin.destroy(); } catch { /* ignore */ }
    try { if (state.iconWin && !state.iconWin.isDestroyed()) state.iconWin.destroy(); } catch { /* ignore */ }
  }

  registerIpc();
  createWindows();
  startPolling();

  return {
    addMessage, addUpdates, addAppUpdate, markAllRead, showPanel, hidePanel,
    send: sendToPanel, sendToIcon,
    debugState: () => ({ pinned: state.pinned, tab: state.tab, side: state.side, panelVisible: Boolean(state.panelWin && state.panelWin.isVisible()), iconReady: state.iconReady, panelReady: state.panelReady, unread: unreadCount(), messages: state.messages.length, pos: state.pos }),
    state,
    destroy,
  };
}

export { MIKAN_TOOL_LABELS };
