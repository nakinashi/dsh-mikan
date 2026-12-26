const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dshMikan', {
  info: () => ipcRenderer.invoke('app:info'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  setConfigMany: (patch) => ipcRenderer.invoke('config:setMany', patch),
  toolsInfo: () => ipcRenderer.invoke('tools:info'),
  pickFolder: (opts) => ipcRenderer.invoke('dialog:pickFolder', opts || {}),
  pickFile: (opts) => ipcRenderer.invoke('dialog:pickFile', opts || {}),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  exportConfigFile: () => ipcRenderer.invoke('config:exportFile'),
  importConfigFile: () => ipcRenderer.invoke('config:importFile'),

  // 压制器
  scanStaging: () => ipcRenderer.invoke('staging:scan'),
  scanFiles: () => ipcRenderer.invoke('staging:files'),
  processPairs: (pairs, opts) => ipcRenderer.invoke('mkv:process', { pairs, ...(opts || {}) }),
  coverList: () => ipcRenderer.invoke('cover:list'),
  coverProcess: (videos, cover) => ipcRenderer.invoke('cover:process', { videos, cover }),
  biliScan: () => ipcRenderer.invoke('bili:scan'),
  biliConvert: (items) => ipcRenderer.invoke('bili:convert', { items }),

  // 搜索 / 追番 / 更新 / 点单 / 下载器 / 媒体库
  sourcesList: () => ipcRenderer.invoke('sources:list'),
  sourcesSearch: (payload) => ipcRenderer.invoke('sources:search', payload),
  mikanSeason: (year, season) => ipcRenderer.invoke('mikan:season', { year, season }),
  mikanBangumi: (bangumiId, title) => ipcRenderer.invoke('mikan:bangumi', { bangumiId, title }),
  mikanWorks: (args) => ipcRenderer.invoke('mikan:works', args || {}),
  subSchedule: () => ipcRenderer.invoke('sub:schedule'),
  subSubscribe: (args) => ipcRenderer.invoke('sub:subscribe', args || {}),
  subSilent: (id, silent) => ipcRenderer.invoke('sub:silent', { id, silent }),
  subRemove: (id) => ipcRenderer.invoke('sub:remove', { id }),
  subAdvance: (args) => ipcRenderer.invoke('sub:advance', args || {}),
  updatesStatus: () => ipcRenderer.invoke('updates:status'),
  updatesCheck: () => ipcRenderer.invoke('updates:check'),
  updatesAck: () => ipcRenderer.invoke('updates:ack'),
  orderGet: () => ipcRenderer.invoke('order:get'),
  orderAdd: (items) => ipcRenderer.invoke('order:add', items || []),
  orderRemove: (hash) => ipcRenderer.invoke('order:remove', hash),
  orderClear: () => ipcRenderer.invoke('order:clear'),
  orderConfirm: (hashes) => ipcRenderer.invoke('order:confirm', hashes || []),
  downloadDirect: (hashes) => ipcRenderer.invoke('download:direct', { hashes: hashes || [] }),
  downloaderInfo: () => ipcRenderer.invoke('downloader:info'),
  downloaderTasks: () => ipcRenderer.invoke('downloader:tasks'),
  downloaderPause: (gid) => ipcRenderer.invoke('downloader:pause', gid),
  downloaderResume: (gid) => ipcRenderer.invoke('downloader:resume', gid),
  downloaderRemove: (gid) => ipcRenderer.invoke('downloader:remove', gid),
  downloaderOpenFolder: (gid) => ipcRenderer.invoke('downloader:openFolder', gid),
  statusOverview: (force) => ipcRenderer.invoke('status:overview', { force: force === true }),
  mediaOp: (args) => ipcRenderer.invoke('media:op', args || {}),
  mediaCatalog: (args) => ipcRenderer.invoke('media:catalog', args || {}),
  mediaNames: (args) => ipcRenderer.invoke('media:names', args || {}),
  mediaAlign: (args) => ipcRenderer.invoke('media:align', args || {}),

  // 应用自动更新
  appUpdateCheck: () => ipcRenderer.invoke('app:updateCheck'),
  appUpdateCheckPrerelease: () => ipcRenderer.invoke('app:updateCheckPrerelease'),
  appUpdateInstall: () => ipcRenderer.invoke('app:updateInstall'),
  appUpdateState: () => ipcRenderer.invoke('app:updateState'),
  appUpdatePrefsGet: () => ipcRenderer.invoke('app:updatePrefsGet'),
  appUpdatePrefsSet: (patch) => ipcRenderer.invoke('app:updatePrefsSet', patch),
  appUpdateCacheInfo: () => ipcRenderer.invoke('app:updateCacheInfo'),
  appUpdateCacheClear: () => ipcRenderer.invoke('app:updateCacheClear'),
  windowMinimize: () => ipcRenderer.send('window:minimize'),
  windowClose: () => ipcRenderer.send('window:close'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onWindowMaximized: (cb) => {
    const l = (_event, d) => { try { cb(d); } catch { /* ignore */ } };
    ipcRenderer.on('window:maximized', l);
    return () => ipcRenderer.removeListener('window:maximized', l);
  },
  uiGetPrefs: () => ipcRenderer.invoke('ui:get'),
  uiSetPrefs: (patch) => ipcRenderer.invoke('ui:set', patch),
  uiPickBackground: () => ipcRenderer.invoke('ui:pickBackground'),
  uiClearBackground: () => ipcRenderer.invoke('ui:clearBackground'),
  uiReset: () => ipcRenderer.invoke('ui:reset'),
  toolUpdatesCheck: () => ipcRenderer.invoke('tools:updateCheck'),
  toolUpdatesRun: () => ipcRenderer.invoke('tools:updateRun'),
  onToolUpdateProgress: (cb) => {
    const listener = (_event, data) => { try { cb(data); } catch { /* ignore */ } };
    ipcRenderer.on('tool-update-progress', listener);
    return () => ipcRenderer.removeListener('tool-update-progress', listener);
  },
  onAppUpdateStatus: (cb) => {
    const listener = (_event, data) => { try { cb(data); } catch { /* ignore */ } };
    ipcRenderer.on('app:update-status', listener);
    return () => ipcRenderer.removeListener('app:update-status', listener);
  },

  // Agent（AI 交互）
  aiSettingsGet: () => ipcRenderer.invoke('ai:settings:get'),
  aiSettingsSave: (patch) => ipcRenderer.invoke('ai:settings:save', patch || {}),
  aiSettingsTest: (form) => ipcRenderer.invoke('ai:settings:test', form || {}),
  aiChatsList: () => ipcRenderer.invoke('ai:chats:list'),
  aiChatGet: (id) => ipcRenderer.invoke('ai:chats:get', id),
  aiChatCreate: () => ipcRenderer.invoke('ai:chats:create'),
  aiChatDelete: (id) => ipcRenderer.invoke('ai:chats:delete', id),
  aiSend: (args) => ipcRenderer.invoke('ai:send', args || {}),
  aiStop: (runId) => ipcRenderer.invoke('ai:stop', runId),
  aiConfirm: (args) => ipcRenderer.invoke('ai:confirm', args || {}),
  onAiEvent: (cb) => {
    const listener = (_event, data) => { try { cb(data); } catch { /* ignore */ } };
    ipcRenderer.on('ai:event', listener);
    return () => ipcRenderer.removeListener('ai:event', listener);
  },

  // 悬浮窗 / 主窗口联动
  onSwitchTab: (cb) => {
    const listener = (_event, tab) => { try { cb(tab); } catch { /* ignore */ } };
    ipcRenderer.on('app:switch-tab', listener);
    return () => ipcRenderer.removeListener('app:switch-tab', listener);
  },
  onOpenAgentSettings: (cb) => {
    const listener = () => { try { cb(); } catch { /* ignore */ } };
    ipcRenderer.on('app:open-agent-settings', listener);
    return () => ipcRenderer.removeListener('app:open-agent-settings', listener);
  },
  floatHover: (target, hover) => ipcRenderer.send('float:hover', { target, hover: Boolean(hover) }),
  floatTogglePin: () => ipcRenderer.send('float:togglePin'),
  floatOpenMain: (tab) => ipcRenderer.send('float:openMain', { tab: tab || 'follow' }),
  floatOpenAgentSettings: () => ipcRenderer.send('float:openAgentSettings'),
  floatApplyTheme: (theme) => ipcRenderer.send('float:applyTheme', theme),
  floatGetPos: () => ipcRenderer.invoke('float:getPos'),
  floatSetPos: (x, y) => ipcRenderer.send('float:setPos', { x, y }),
  floatDragStart: () => ipcRenderer.send('float:dragStart'),
  floatDragMove: () => ipcRenderer.send('float:dragMove'),
  floatDragEnd: () => ipcRenderer.send('float:dragEnd'),
  floatGetEnabled: () => ipcRenderer.invoke('float:getEnabled'),
  floatSetEnabled: (enabled) => ipcRenderer.invoke('float:setEnabled', Boolean(enabled)),
  floatGetMessages: () => ipcRenderer.invoke('float:getMessages'),
  floatSetTab: (tab) => ipcRenderer.send('float:setTab', tab),
  floatMarkAllRead: () => ipcRenderer.send('float:markAllRead'),
  floatOpenMessage: (id) => ipcRenderer.send('float:openMessage', id),
  onFloatMessages: (cb) => {
    const l = (_event, d) => { try { cb(d); } catch { /* ignore */ } };
    ipcRenderer.on('float:messages-updated', l);
    return () => ipcRenderer.removeListener('float:messages-updated', l);
  },
  onFloatShow: (cb) => {
    const l = (_event, d) => { try { cb(d); } catch { /* ignore */ } };
    ipcRenderer.on('float:show-panel', l);
    return () => ipcRenderer.removeListener('float:show-panel', l);
  },
  onFloatSide: (cb) => {
    const l = (_event, d) => { try { cb(d); } catch { /* ignore */ } };
    ipcRenderer.on('float:panel-side', l);
    return () => ipcRenderer.removeListener('float:panel-side', l);
  },
  onFloatTheme: (cb) => {
    const l = (_event, d) => { try { cb(d); } catch { /* ignore */ } };
    ipcRenderer.on('float:theme', l);
    return () => ipcRenderer.removeListener('float:theme', l);
  },
  onFloatUnread: (cb) => {
    const l = (_event, d) => { try { cb(d); } catch { /* ignore */ } };
    ipcRenderer.on('float:unread', l);
    return () => ipcRenderer.removeListener('float:unread', l);
  },
  onFloatEnabled: (cb) => {
    const l = (_event, d) => { try { cb(d); } catch { /* ignore */ } };
    ipcRenderer.on('float:enabled', l);
    return () => ipcRenderer.removeListener('float:enabled', l);
  },

  // 主进程推送：后台订阅检查完成 / 失败
  onUpdatesChanged: (cb) => {
    const onChanged = (_event, data) => { try { cb('changed', data); } catch { /* ignore */ } };
    const onError = (_event, data) => { try { cb('error', data); } catch { /* ignore */ } };
    ipcRenderer.on('updates:changed', onChanged);
    ipcRenderer.on('updates:check-error', onError);
    return () => {
      ipcRenderer.removeListener('updates:changed', onChanged);
      ipcRenderer.removeListener('updates:check-error', onError);
    };
  },
});
