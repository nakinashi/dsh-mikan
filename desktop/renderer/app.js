import { DESKTOP_MANUAL } from './manual.js';

const api = window.dshMikan;
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const baseName = (p) => {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(p || '');
};
const BY_LABEL = { filename: '文件名一致', 'series-episode': '番名 + 集数', manual: '手动配对' };

const state = {
  info: null,
  config: {},
  tools: null,
  scan: null,
  checked: new Map(),       // 字幕压制：video -> pair（含手动添加）
  manualPairs: new Map(),   // 手动配对添加的（video -> pair）
  busy: false,
  cover: { list: null, checked: new Set(), busy: false },
  bili: { scan: null, checked: new Map(), busy: false },
};

function setMsg(id, text, isError) {
  const node = $(id);
  if (!node) return;
  node.textContent = text || '';
  node.classList.toggle('error', Boolean(isError));
}

/* ---------------- 无边框主窗口：自绘标题栏控制 ---------------- */

function updateWindowMaxButton(maximized) {
  const b = $('winMaxBtn');
  if (!b) return;
  b.textContent = maximized ? '❐' : '□';
  b.title = maximized ? '还原' : '最大化';
  b.setAttribute('aria-label', maximized ? '还原' : '最大化');
}
async function toggleWindowMaximize() {
  try {
    const r = await api.windowToggleMaximize?.();
    if (r && r.ok) updateWindowMaxButton(Boolean(r.maximized));
  } catch { /* ignore */ }
}
if ($('winMinBtn')) $('winMinBtn').addEventListener('click', () => { try { api.windowMinimize?.(); } catch { /* ignore */ } });
if ($('winCloseBtn')) $('winCloseBtn').addEventListener('click', () => { try { api.windowClose?.(); } catch { /* ignore */ } });
if ($('winMaxBtn')) $('winMaxBtn').addEventListener('click', toggleWindowMaximize);
if ($('titlebar')) $('titlebar').addEventListener('dblclick', (e) => { if (e.target && e.target.closest && e.target.closest('.tb-btn')) return; toggleWindowMaximize(); });
if (api.windowIsMaximized) api.windowIsMaximized().then((r) => { if (r && r.ok) updateWindowMaxButton(Boolean(r.maximized)); }).catch(() => {});
if (api.onWindowMaximized) api.onWindowMaximized((d) => updateWindowMaxButton(Boolean(d && d.maximized)));

/* ---------------- 顶部工具状态 ---------------- */

function renderTools() {
  const t = state.tools;
  if (!t) return;
  const mkv = t.mkv || {};
  const ff = t.ffmpeg || {};
  const cm = $('chipMkv');
  const mkvTag = mkv.source === 'bundled' ? '（内置）' : '';
  cm.textContent = mkv.ok ? `MKVToolNix ✓${mkvTag}${mkv.version ? ' ' + mkv.version : ''}` : 'MKVToolNix ✗ 不可用';
  cm.className = 'chip ' + (mkv.ok ? 'ok' : 'bad');
  cm.title = mkv.ok ? `${mkv.path || ''}${mkv.mkvpropedit ? '  ·  mkvpropedit: ' + mkv.mkvpropedit : ''}` : '请安装 MKVToolNix，或在设置里填 mkvmerge 路径';
  const cf = $('chipFfmpeg');
  const ffTag = ff.source === 'bundled' ? '（内置）' : '';
  cf.textContent = ff.ok ? `ffmpeg ✓${ffTag}${ff.version ? ' ' + ff.version : ''}` : 'ffmpeg ✗ 不可用';
  cf.className = 'chip ' + (ff.ok ? 'ok' : 'bad');
  cf.title = ff.ok ? (ff.path || '') : (ff.reason || '');
}

/* ---------------- Tab ---------------- */

const TAB_TITLES = { follow: '追番', search: '搜索', agent: 'Agent', order: '点单下载', library: '媒体库', mux: '字幕压制', cover: '封面压制', bili: 'B 站缓存', settings: '设置' };

function switchTab(tab) {
  const map = { follow: 'tab-follow', search: 'tab-search', agent: 'tab-agent', order: 'tab-order', library: 'tab-library', mux: 'tab-mux', cover: 'tab-cover', bili: 'tab-bili', settings: 'tab-settings' };
  for (const [name, id] of Object.entries(map)) $(id).classList.toggle('hidden', name !== tab);
  document.querySelectorAll('#tabs .tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
  if ($('pageTitle')) $('pageTitle').textContent = TAB_TITLES[tab] || '';
  // 追番 / 搜索 / 点单：右上角显示 连接模式 + 下载器状态；下方状态条显示各源连接状态
  const netTab = tab === 'follow' || tab === 'search';
  $('netStatus').classList.toggle('hidden', !netTab);
  $('stMode').style.display = netTab ? '' : 'none';
  $('stDownloader').style.display = netTab ? '' : 'none';
  if (netTab) ensureStatus();
  // 压制相关（字幕 / 封面 / B 站缓存）：右上角显示两个内置工具的状态
  const toolTab = tab === 'mux' || tab === 'cover' || tab === 'bili';
  $('chipMkv').style.display = toolTab ? '' : 'none';
  $('chipFfmpeg').style.display = toolTab ? '' : 'none';
  // 切回这些页面时刷新数据（Agent / 其他入口改过订阅、点单、更新后能看到最新状态）
  if (tab === 'order') { refreshOrder(); refreshDownloadTasks(); switchOrderSub(orderSubTab, { noRefresh: true }); }
  if (tab === 'follow') { refreshUpdates(); refreshSubs(); }
  if (tab === 'settings') { refreshFloatEnabled(); refreshUpdatePrefs(); refreshUpdateCacheInfo(); }
}
document.querySelectorAll('#tabs .tab').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
if (api.onSwitchTab) {
  api.onSwitchTab((tab) => {
    if (tab && ['follow', 'search', 'agent', 'order', 'library', 'mux', 'cover', 'bili', 'settings'].includes(tab)) switchTab(tab);
  });
}

/* ---------------- 顶部状态条（连接模式 / 下载器 / 源连接） ---------------- */

let statusData = null;
let statusAt = 0;
let statusBusy = false;

function renderNetStatus(d) {
  statusData = d;
  statusAt = Date.now();
  const env = d.env || {};
  const dl = d.downloader || {};
  const mode = env.mode === 'proxy' ? `代理${env.proxy ? '（' + env.proxy + '）' : ''}` : (env.mode === 'direct' ? '直连' : '未知');
  const m = $('stMode');
  m.textContent = '连接模式：' + mode;
  m.className = 'chip ' + (env.mode ? 'ok' : 'bad');
  m.title = env.mode === 'proxy' ? '通过代理访问源站' : (env.mode === 'direct' ? '直连（不走代理）' : '尚未探测到连接模式');
  const dc = $('stDownloader');
  const typeName = dl.type === 'qbittorrent' ? 'qBittorrent' : (dl.type === 'bitcomet' ? 'BitComet' : (dl.type === 'builtin' ? '内置 aria2c' : (dl.type || '下载器')));
  dc.textContent = `下载器：${typeName} ${dl.ok ? '✓' : '✗'}${dl.ok && dl.version ? ' ' + dl.version : ''}`;
  dc.className = 'chip ' + (dl.ok ? 'ok' : 'bad');
  dc.title = dl.ok ? (dl.base || '') : (dl.reason || '未就绪');
  const box = $('stSources');
  box.textContent = '';
  box.appendChild(el('span', 'lbl', '源连接：'));
  const list = d.sources || [];
  if (list.length === 0) box.appendChild(el('span', 'chip', '没有可显示的源'));
  for (const s of list) {
    const c = el('span', 'chip ' + (s.ok ? 'ok' : 'bad'), `${s.label || s.id} ${s.ok ? '✓' : '✗'}`);
    c.title = s.ok ? '已连接' : (s.reason || '不可用');
    box.appendChild(c);
  }
  // 状态更新后，让搜索源下拉跟着可用性刷新（只列可用的源）
  renderSearchSourceOptions();
}

async function refreshStatus(force) {
  if (statusBusy) return;
  statusBusy = true;
  const btn = $('stRefreshBtn');
  btn.disabled = true;
  btn.textContent = '检测中…';
  const m = $('stMode');
  m.textContent = '连接模式：检测中…';
  m.className = 'chip';
  try {
    const d = await api.statusOverview(force === true);
    if (d && d.ok) renderNetStatus(d);
    else { m.textContent = '连接模式：获取失败'; m.className = 'chip bad'; }
  } catch (err) {
    m.textContent = '连接模式：获取失败';
    m.className = 'chip bad';
  } finally {
    statusBusy = false;
    btn.disabled = false;
    btn.textContent = '刷新状态';
  }
}

function ensureStatus() {
  if (!statusData) { refreshStatus(false); return; }
  if (Date.now() - statusAt > 30000) refreshStatus(true);
}

$('stRefreshBtn').addEventListener('click', () => refreshStatus(true));

/* ================= 字幕压制 ================= */

function updateProcessBtn() {
  const n = state.checked.size;
  $('processBtn').disabled = state.busy || n === 0;
  $('pickCount').textContent = n > 0 ? `(${n})` : '';
}

function setMuxBusy(busy) {
  state.busy = busy;
  $('scanBtn').disabled = busy;
  $('saveBtn').disabled = busy;
  $('pickBtn').disabled = busy;
  $('refreshToolsBtn').disabled = busy;
  updateProcessBtn();
}

function manualSubtitlePool() {
  const used = new Set();
  for (const p of state.manualPairs.values()) for (const s of p.subtitles || []) used.add(s);
  return (state.scan?.unusedSubtitles || []).filter((s) => !used.has(s));
}

function renderManualPanel() {
  const panel = $('manualPanel');
  const unmatched = (state.scan?.unmatchedVideos || []).filter((v) => !state.manualPairs.has(v.video));
  const unused = manualSubtitlePool();
  if (!state.scan || !state.scan.ok || unmatched.length === 0 || unused.length === 0) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  const sel = $('manualVideo');
  sel.textContent = '';
  for (const v of unmatched) {
    const opt = document.createElement('option');
    opt.value = v.video;
    opt.textContent = baseName(v.video);
    sel.appendChild(opt);
  }
  const box = $('manualSubs');
  box.textContent = '';
  for (const s of unused) {
    const lab = el('label', 'subcheck');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = s;
    lab.appendChild(cb);
    lab.appendChild(el('span', '', baseName(s)));
    box.appendChild(lab);
  }
  setMsg('manualMsg', '');
}

function renderScan() {
  const r = state.scan;
  const summary = $('summary');
  const results = $('results');
  results.textContent = '';
  if (!r || !r.ok) {
    summary.classList.add('hidden');
    $('manualPanel').classList.add('hidden');
    return;
  }
  const unmatched = r.unmatchedVideos || [];
  const unused = r.unusedSubtitles || [];
  summary.classList.remove('hidden');
  summary.textContent = `视频 ${r.counts.videos} · 字幕 ${r.counts.subtitles} · 可自动配对 ${r.matchedCount} · 手动配对 ${state.manualPairs.size} · 未匹配视频 ${unmatched.length} · 未用字幕 ${unused.length}`;

  const pairs = [...(r.matched || []), ...state.manualPairs.values()];
  if (pairs.length === 0) {
    results.appendChild(el('p', 'hint', '没有可配对的「视频 + 字幕」组合。'));
  } else {
    const list = el('div', 'pair-list');
    for (const pair of pairs) {
      const row = el('label', 'pair');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = state.checked.has(pair.video);
      cb.addEventListener('change', () => {
        if (cb.checked) state.checked.set(pair.video, pair);
        else state.checked.delete(pair.video);
        updateProcessBtn();
      });
      row.appendChild(cb);

      const main = el('div', 'pair-main');
      main.appendChild(el('div', 'pair-title', baseName(pair.video)));
      const metaBits = [];
      if (pair.series) metaBits.push(pair.series);
      if (pair.episode) metaBits.push('第 ' + pair.episode + ' 集');
      if (metaBits.length) main.appendChild(el('div', 'pair-meta', metaBits.join(' · ')));
      const subs = pair.subtitles && pair.subtitles.length ? pair.subtitles : [pair.subtitle];
      main.appendChild(el('div', 'pair-subs', subs.map(baseName).join('  ·  ')));
      row.appendChild(main);
      row.appendChild(el('span', 'badge', BY_LABEL[pair.by] || pair.by || ''));
      list.appendChild(row);
    }
    results.appendChild(list);
  }

  if (unmatched.length) {
    const d = document.createElement('details');
    d.appendChild(el('summary', '', `未匹配的视频（${unmatched.length}）`));
    const ul = el('ul');
    for (const v of unmatched) ul.appendChild(el('li', '', baseName(v.video || v)));
    d.appendChild(ul);
    results.appendChild(d);
  }
  if (unused.length) {
    const d = document.createElement('details');
    d.appendChild(el('summary', '', `未用到的字幕（${unused.length}）`));
    const ul = el('ul');
    for (const s of unused) ul.appendChild(el('li', '', baseName(s)));
    d.appendChild(ul);
    results.appendChild(d);
  }
  renderManualPanel();
}

async function doScan() {
  if (state.busy) return;
  setMsg('scanMsg', '扫描中…');
  try {
    const r = await api.scanStaging();
    if (!r || !r.ok) {
      state.scan = null;
      state.checked.clear();
      state.manualPairs.clear();
      $('processLog').textContent = '';
      renderScan();
      updateProcessBtn();
      setMsg('scanMsg', (r && r.reason) || '扫描失败', true);
      return;
    }
    state.scan = r;
    state.checked = new Map((r.matched || []).map((p) => [p.video, p]));
    state.manualPairs = new Map();
    $('processLog').textContent = '';
    setMsg('scanMsg', '');
    renderScan();
    updateProcessBtn();
  } catch (err) {
    setMsg('scanMsg', '扫描失败：' + (err && err.message ? err.message : err), true);
  }
}

function onManualAdd() {
  const video = $('manualVideo').value;
  const subs = [...document.querySelectorAll('#manualSubs input:checked')].map((i) => i.value);
  if (!video || subs.length === 0) {
    setMsg('manualMsg', '请选择视频和至少一个字幕', true);
    return;
  }
  const info = (state.scan?.unmatchedVideos || []).find((x) => x.video === video) || {};
  const pair = { video, subtitle: subs[0], subtitles: subs, series: info.series || '', episode: info.episode || 0, by: 'manual' };
  state.manualPairs.set(video, pair);
  state.checked.set(video, pair);
  renderScan();
  updateProcessBtn();
}

async function doProcess() {
  if (state.busy) return;
  const pairs = [...state.checked.values()];
  if (pairs.length === 0) return;
  setMuxBusy(true);
  const log = $('processLog');
  log.textContent = '';
  const total = pairs.length;
  let done = 0;
  let ok = 0;
  setMsg('scanMsg', `压制中… 0/${total}`);
  try {
    for (let i = 0; i < pairs.length; i += 10) {
      const batch = pairs.slice(i, i + 10);
      const r = await api.processPairs(batch);
      if (!r || !Array.isArray(r.results)) {
        setMsg('scanMsg', (r && r.reason) || '压制失败', true);
        break;
      }
      for (const res of r.results) {
        done += 1;
        if (res.ok) ok += 1;
        const row = el('div', 'logrow ' + (res.ok ? 'ok' : 'fail'));
        row.appendChild(el('span', 'logicon', res.ok ? '✓' : '✗'));
        row.appendChild(el('span', 'logn', baseName(res.video)));
        if (res.ok) {
          row.appendChild(el('span', 'logdetail', '→ ' + (res.output || '')));
          if (res.tracksPreserved === false) row.appendChild(el('span', 'warn', '轨道可能丢失'));
          if (res.chineseDefault === false) row.appendChild(el('span', 'warn', '中文字幕未设为默认'));
        } else {
          row.appendChild(el('span', 'logdetail', res.reason || '失败'));
        }
        log.appendChild(row);
      }
      setMsg('scanMsg', `压制中… ${done}/${total}`);
    }
    if (done > 0) setMsg('scanMsg', `压制完成：成功 ${ok} / ${total}`);
  } catch (err) {
    setMsg('scanMsg', '压制失败：' + (err && err.message ? err.message : err), true);
  } finally {
    setMuxBusy(false);
  }
}

$('pickBtn').addEventListener('click', async () => {
  const r = await api.pickFolder({ title: '选择下载中转站目录', defaultPath: $('stagingPath').value || undefined });
  if (r && r.ok && r.path) $('stagingPath').value = r.path;
});

$('saveBtn').addEventListener('click', async () => {
  const savePath = $('stagingPath').value.trim();
  const r = await api.setConfig({ savePath });
  if (r && r.ok) {
    state.config = r.config || state.config;
    setMsg('settingsMsg', '已保存');
  } else {
    setMsg('settingsMsg', (r && r.reason) || '保存失败', true);
  }
});

$('scanBtn').addEventListener('click', doScan);
$('processBtn').addEventListener('click', doProcess);
$('manualAddBtn').addEventListener('click', onManualAdd);
$('refreshToolsBtn').addEventListener('click', async () => {
  const r = await api.toolsInfo();
  if (r && r.ok) {
    state.tools = r;
    renderTools();
  }
});

/* ================= 封面压制 ================= */

function updateCoverBtn() {
  const n = state.cover.checked.size;
  $('coverProcessBtn').disabled = state.cover.busy || n === 0;
  $('coverCount').textContent = n > 0 ? `(${n})` : '';
}

function setCoverBusy(busy) {
  state.cover.busy = busy;
  $('coverScanBtn').disabled = busy;
  $('coverPickBtn').disabled = busy;
  updateCoverBtn();
}

function renderCover() {
  const l = state.cover.list;
  const sum = $('coverSummary');
  const list = $('coverList');
  list.textContent = '';
  if (!l || !l.ok) {
    sum.classList.add('hidden');
    return;
  }
  sum.classList.remove('hidden');
  const extra = [];
  if (!l.ffmpegOk) extra.push('ffmpeg 不可用，MP4 未列出');
  if (l.skippedOther) extra.push('其它格式 ' + l.skippedOther + ' 个未列出');
  sum.textContent = `视频 ${l.videos.length}（MKV ${l.counts.mkv} · MP4 ${l.counts.mp4}）${extra.length ? ' · ' + extra.join(' · ') : ''}`;
  if (l.videos.length === 0) {
    list.appendChild(el('p', 'hint', '中转站里没有可换封面的视频。'));
    return;
  }
  const wrap = el('div', 'pair-list');
  for (const v of l.videos) {
    const row = el('label', 'pair');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = state.cover.checked.has(v);
    cb.addEventListener('change', () => {
      if (cb.checked) state.cover.checked.add(v);
      else state.cover.checked.delete(v);
      updateCoverBtn();
    });
    row.appendChild(cb);
    const main = el('div', 'pair-main');
    main.appendChild(el('div', 'pair-title', baseName(v)));
    main.appendChild(el('div', 'pair-meta', /\.(mp4|m4v)$/i.test(v) ? 'MP4 · ffmpeg 重新封装（只 copy）' : 'MKV · 改附件（mkvpropedit）'));
    row.appendChild(main);
    wrap.appendChild(row);
  }
  list.appendChild(wrap);
}

async function doCoverScan() {
  if (state.cover.busy) return;
  setMsg('coverMsg', '扫描中…');
  $('coverLog').textContent = '';
  try {
    const r = await api.coverList();
    state.cover.list = r && r.ok ? r : null;
    state.cover.checked = new Set(r && r.ok ? (r.videos || []) : []);
    renderCover();
    updateCoverBtn();
    if (!r || !r.ok) setMsg('coverMsg', (r && r.reason) || '扫描失败', true);
    else setMsg('coverMsg', '');
  } catch (err) {
    setMsg('coverMsg', '扫描失败：' + (err && err.message ? err.message : err), true);
  }
}

async function doCoverProcess() {
  if (state.cover.busy) return;
  const cover = $('coverPath').value.trim();
  const videos = [...state.cover.checked];
  if (!cover) { setMsg('coverMsg', '先选一张封面图片', true); return; }
  if (videos.length === 0) return;
  setCoverBusy(true);
  const log = $('coverLog');
  log.textContent = '';
  const total = videos.length;
  let done = 0;
  let ok = 0;
  setMsg('coverMsg', `处理中… 0/${total}`);
  try {
    for (let i = 0; i < videos.length; i += 20) {
      const batch = videos.slice(i, i + 20);
      const r = await api.coverProcess(batch, cover);
      if (!r || !Array.isArray(r.results)) {
        setMsg('coverMsg', (r && r.reason) || '处理失败', true);
        break;
      }
      for (const res of r.results) {
        done += 1;
        if (res.ok) ok += 1;
        const row = el('div', 'logrow ' + (res.ok ? 'ok' : 'fail'));
        row.appendChild(el('span', 'logicon', res.ok ? '✓' : '✗'));
        row.appendChild(el('span', 'logn', baseName(res.video)));
        if (res.ok) {
          row.appendChild(el('span', 'logdetail', res.mode === 'remux' ? 'MP4 已重新封装并替换原文件' : (res.mode === 'replace' ? '封面附件已替换' : (res.mode === 'add' ? '封面附件已新增' : '完成'))));
        } else {
          row.appendChild(el('span', 'logdetail', res.reason || '失败'));
        }
        log.appendChild(row);
      }
      setMsg('coverMsg', `处理中… ${done}/${total}`);
    }
    if (done > 0) setMsg('coverMsg', `完成：成功 ${ok} / ${total}`);
  } catch (err) {
    setMsg('coverMsg', '处理失败：' + (err && err.message ? err.message : err), true);
  } finally {
    setCoverBusy(false);
  }
}

$('coverPickBtn').addEventListener('click', async () => {
  const r = await api.pickFile({ title: '选择封面图片', defaultPath: $('coverPath').value || undefined, filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }] });
  if (r && r.ok && r.path) $('coverPath').value = r.path;
});
$('coverScanBtn').addEventListener('click', doCoverScan);
$('coverProcessBtn').addEventListener('click', doCoverProcess);

/* ================= B 站缓存转换 ================= */

function updateBiliBtn() {
  const n = state.bili.checked.size;
  $('biliProcessBtn').disabled = state.bili.busy || n === 0;
  $('biliCount').textContent = n > 0 ? `(${n})` : '';
}

function setBiliBusy(busy) {
  state.bili.busy = busy;
  $('biliScanBtn').disabled = busy;
  $('biliPickBtn').disabled = busy;
  $('biliSaveBtn').disabled = busy;
  updateBiliBtn();
}

function renderBili() {
  const r = state.bili.scan;
  const sum = $('biliSummary');
  const list = $('biliList');
  list.textContent = '';
  if (!r || !r.ok) {
    sum.classList.add('hidden');
    return;
  }
  sum.classList.remove('hidden');
  sum.textContent = `找到 ${r.items.length} 对（完整 ${r.counts.pairs - r.counts.incomplete} · 不完整 ${r.counts.incomplete}）· 输出到 ${r.outputRoot}`;
  if (r.items.length === 0) {
    list.appendChild(el('p', 'hint', '缓存目录里没有找到可转换的 m4s 分片。'));
    return;
  }
  const wrap = el('div', 'pair-list');
  for (const it of r.items) {
    const key = it.dir + '|' + it.title;
    const row = el('label', 'pair');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = state.bili.checked.has(key);
    cb.addEventListener('change', () => {
      if (cb.checked) state.bili.checked.set(key, it);
      else state.bili.checked.delete(key);
      updateBiliBtn();
    });
    row.appendChild(cb);
    const main = el('div', 'pair-main');
    main.appendChild(el('div', 'pair-title', it.title || '(无标题)'));
    main.appendChild(el('div', 'pair-meta', `${it.size || ''}${it.complete ? '' : ' · 只有一路音频/视频'}`));
    row.appendChild(main);
    row.appendChild(el('span', 'badge', it.complete ? '完整' : '不完整'));
    wrap.appendChild(row);
  }
  list.appendChild(wrap);
}

async function doBiliScan() {
  if (state.bili.busy) return;
  setMsg('biliMsg', '扫描中…');
  $('biliLog').textContent = '';
  try {
    const r = await api.biliScan();
    state.bili.scan = r && r.ok ? r : null;
    state.bili.checked = new Map();
    if (r && r.ok) for (const it of r.items) if (it.complete) state.bili.checked.set(it.dir + '|' + it.title, it);
    renderBili();
    updateBiliBtn();
    if (!r || !r.ok) setMsg('biliMsg', (r && r.reason) || '扫描失败', true);
    else setMsg('biliMsg', '');
  } catch (err) {
    setMsg('biliMsg', '扫描失败：' + (err && err.message ? err.message : err), true);
  }
}

async function doBiliConvert() {
  if (state.bili.busy) return;
  const items = [...state.bili.checked.values()];
  if (items.length === 0) return;
  setBiliBusy(true);
  const log = $('biliLog');
  log.textContent = '';
  const total = items.length;
  let done = 0;
  let ok = 0;
  setMsg('biliMsg', `转换中… 0/${total}`);
  try {
    for (let i = 0; i < items.length; i += 20) {
      const batch = items.slice(i, i + 20);
      const r = await api.biliConvert(batch);
      if (!r || !Array.isArray(r.results)) {
        setMsg('biliMsg', (r && r.reason) || '转换失败', true);
        break;
      }
      for (const res of r.results) {
        done += 1;
        if (res.ok) ok += 1;
        const row = el('div', 'logrow ' + (res.ok ? 'ok' : 'fail'));
        row.appendChild(el('span', 'logicon', res.ok ? '✓' : '✗'));
        row.appendChild(el('span', 'logn', res.title || baseName(res.video || res.audio)));
        row.appendChild(el('span', 'logdetail', res.ok ? `→ ${res.out || ''}${res.size ? '（' + res.size + '）' : ''}` : (res.reason || '失败')));
        log.appendChild(row);
      }
      setMsg('biliMsg', `转换中… ${done}/${total}`);
    }
    if (done > 0) setMsg('biliMsg', `转换完成：成功 ${ok} / ${total}`);
  } catch (err) {
    setMsg('biliMsg', '转换失败：' + (err && err.message ? err.message : err), true);
  } finally {
    setBiliBusy(false);
  }
}

$('biliPickBtn').addEventListener('click', async () => {
  const r = await api.pickFolder({ title: '选择 B 站缓存目录', defaultPath: $('biliPath').value || undefined });
  if (r && r.ok && r.path) $('biliPath').value = r.path;
});
$('biliSaveBtn').addEventListener('click', async () => {
  const biliCachePath = $('biliPath').value.trim();
  const r = await api.setConfig({ biliCachePath });
  if (r && r.ok) {
    state.config = r.config || state.config;
    setMsg('biliMsg', '已保存');
  } else {
    setMsg('biliMsg', (r && r.reason) || '保存失败', true);
  }
});
$('biliScanBtn').addEventListener('click', doBiliScan);
$('biliProcessBtn').addEventListener('click', doBiliConvert);

/* ================= 追番 / 搜索 / 点单 / 媒体库 / 设置 ================= */

const FILTER_LABELS = { type: '类型', subtitle: '字幕', publisher: '发布者', fansub: '字幕组', category: '分类', provider: '子源', preset: '预设' };
let sourceList = [];
let currentBangumi = null;

function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = b;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return v.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
}

/* ---- 追番：当季浏览 ---- */

/* ---------------- 弹层窗口（按插件 Overlay 的方式） ---------------- */

const overlay = { type: null, data: null };
let subsCache = [];
const browse = { level: '', year: 0, season: '', bangumiId: '', title: '', weekday: '', subgroupId: '', subgroupName: '' };
let bangumiData = null;
let worksData = null;
let worksGroupByLang = false;
let worksLimit = 60;
let srcShowing = 30;

function closeOverlay() {
  $('overlay').classList.add('hidden');
  overlay.type = null;
  overlay.data = null;
  $('overlayTitle').textContent = '';
  $('overlayActions').textContent = '';
  $('overlayContent').textContent = '';
  setMsg('overlayNotice', '');
}

function showOverlay() {
  $('overlay').classList.remove('hidden');
}

function overlayNotice(text, isErr) {
  setMsg('overlayNotice', text || '', Boolean(isErr));
}

function setOverlayTitle(parts) {
  const box = $('overlayTitle');
  box.textContent = '';
  parts.forEach((p, i) => {
    if (i > 0) box.appendChild(el('span', 'bcsep', '›'));
    if (p.onClick) {
      const b = el('button', 'bclink', p.text);
      b.type = 'button';
      b.addEventListener('click', p.onClick);
      box.appendChild(b);
    } else {
      box.appendChild(el(p.strong ? 'strong' : 'span', p.strong ? '' : 'bcw', p.text));
    }
  });
}

function setOverlayBack(backFn) {
  const box = $('overlayActions');
  box.textContent = '';
  if (!backFn) return;
  const b = el('button', 'btn small', '返回上一级');
  b.type = 'button';
  b.addEventListener('click', backFn);
  box.appendChild(b);
}

function overlayContent() {
  return $('overlayContent');
}

$('overlayClose').addEventListener('click', closeOverlay);
$('overlay').addEventListener('mousedown', (e) => { if (e.target === $('overlay')) closeOverlay(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('overlay').classList.contains('hidden')) closeOverlay();
});

function openManual() {
  overlay.type = 'manual';
  overlay.data = null;
  showOverlay();
  overlayNotice('');
  setOverlayTitle([{ text: '追番助手 · 用户手册', strong: true }]);
  setOverlayBack(null);
  const box = overlayContent();
  box.textContent = '';
  for (const [title, items] of DESKTOP_MANUAL) {
    const sec = el('div', 'manual-sec');
    sec.appendChild(el('div', 'sub-title', title));
    for (const line of items) sec.appendChild(el('div', 'manual-line', '· ' + line));
    box.appendChild(sec);
  }
}

$('manualBtn').addEventListener('click', openManual);

/* ---- 浏览：当季 / 往季 → 番剧 → 字幕组作品（面包屑） ---- */

function currentSeasonInfo() {
  const now = new Date();
  const m = now.getMonth();
  return { year: now.getFullYear(), season: m < 3 ? '冬' : (m < 6 ? '春' : (m < 9 ? '夏' : '秋')) };
}

async function openSeasonBrowse(year, season) {
  const y = Number(year) || currentSeasonInfo().year;
  const s = season || currentSeasonInfo().season;
  Object.assign(browse, { year: y, season: s, level: 'season', bangumiId: '', title: '', weekday: '', subgroupId: '', subgroupName: '' });
  overlay.type = 'browse';
  showOverlay();
  overlayNotice('');
  setOverlayTitle([{ text: `${y}${s}`, strong: true }]);
  setOverlayBack(() => closeOverlay());
  const box = overlayContent();
  box.textContent = '加载中…';
  try {
    const r = await api.mikanSeason(y, s);
    if (overlay.type !== 'browse' || browse.level !== 'season' || browse.year !== y || browse.season !== s) return;
    if (!r || !r.ok) { box.textContent = (r && r.reason) || '加载失败'; return; }
    renderSeasonBrowse(r);
  } catch (err) {
    if (overlay.type === 'browse' && browse.level === 'season') box.textContent = '加载失败：' + (err && err.message ? err.message : err);
  }
}

function renderSeasonBrowse(r) {
  if (overlay.type !== 'browse' || browse.level !== 'season') return;
  setOverlayTitle([{ text: `${r.year}${r.season}`, strong: true }]);
  setOverlayBack(() => closeOverlay());
  const box = overlayContent();
  box.textContent = '';
  let total = 0;
  for (const g of r.groups || []) {
    const items = g.items || [];
    total += items.length;
    const d = document.createElement('details');
    d.className = 'fold';
    d.open = false;
    d.appendChild(el('summary', '', `${g.label}（${g.count || items.length}）`));
    const wrap = el('div', 'titlelist');
    for (const it of items) {
      const b = el('button', 'titlelink', it.title);
      b.type = 'button';
      b.title = '查看字幕组 / 订阅';
      b.addEventListener('click', () => openBangumi(it.id, it.title));
      wrap.appendChild(b);
    }
    d.appendChild(wrap);
    box.appendChild(d);
  }
  if (total === 0) box.appendChild(el('p', 'hint', '这个季度没有拉到番剧列表。'));
}

function isSubscribedGroup(bangumiId, sg) {
  return subsCache.some((s) => String(s.bangumiId || '') === String(bangumiId || '') && (s.subgroups || []).some((g) => {
    const idMatch = sg.subgroupId && g.subgroupId ? String(g.subgroupId) === String(sg.subgroupId) : true;
    const nameMatch = !sg.subgroupId && !g.subgroupId ? String(g.name || '') === String(sg.name || '') : true;
    return idMatch && nameMatch;
  }));
}

async function openBangumi(id, title) {
  Object.assign(browse, { level: 'bangumi', bangumiId: id, title: title || '', weekday: '', subgroupId: '', subgroupName: '' });
  overlay.type = 'browse';
  showOverlay();
  overlayNotice('');
  const hasSeason = Boolean(browse.year && browse.season);
  setOverlayTitle([
    hasSeason ? { text: `${browse.year}${browse.season}`, onClick: () => openSeasonBrowse(browse.year, browse.season) } : null,
    { text: title || id, strong: true },
  ].filter(Boolean));
  setOverlayBack(() => { if (hasSeason) openSeasonBrowse(browse.year, browse.season); else closeOverlay(); });
  const box = overlayContent();
  box.textContent = '加载字幕组中…';
  try {
    const r = await api.mikanBangumi(id, title);
    if (overlay.type !== 'browse' || browse.level !== 'bangumi' || browse.bangumiId !== id) return;
    bangumiData = r;
    if (r && r.ok) browse.title = r.title || title || id;
    renderBangumiBrowse(r);
  } catch (err) {
    if (overlay.type === 'browse' && browse.level === 'bangumi') box.textContent = '加载失败：' + (err && err.message ? err.message : err);
  }
}

function renderBangumiBrowse(r) {
  if (overlay.type !== 'browse' || browse.level !== 'bangumi') return;
  const box = overlayContent();
  box.textContent = '';
  if (!r || !r.ok) { box.appendChild(el('p', 'hint', (r && r.reason) || '加载失败')); return; }
  const hasSeason = Boolean(browse.year && browse.season);
  setOverlayTitle([
    hasSeason ? { text: `${browse.year}${browse.season}`, onClick: () => openSeasonBrowse(browse.year, browse.season) } : null,
    { text: r.title || browse.title || browse.bangumiId, strong: true },
  ].filter(Boolean));
  const when = [r.weekday, r.startDate ? `开播 ${r.startDate}` : (r.airDate ? `首播 ${r.airDate}` : '')].filter(Boolean).join(' · ');
  box.appendChild(el('div', 'pair-meta', when || '开播时间未知'));
  const groups = r.subgroups || [];
  if (groups.length === 0) { box.appendChild(el('p', 'hint', '这个番还没有字幕组上传作品。')); return; }
  const list = el('div', 'browse-list');
  for (const sg of groups) {
    const row = el('div', 'browse-row');
    const main = el('div', 'browse-row-main');
    main.appendChild(el('div', 'pair-title', sg.name || sg.subgroupId));
    row.appendChild(main);
    const subscribed = isSubscribedGroup(browse.bangumiId, sg);
    const bSub = el('button', 'btn primary small', subscribed ? '✓ 已订阅' : '订阅');
    bSub.type = 'button';
    bSub.disabled = subscribed;
    bSub.addEventListener('click', () => subscribeGroup(sg));
    row.appendChild(bSub);
    const bWorks = el('button', 'btn small', '查看作品');
    bWorks.type = 'button';
    bWorks.addEventListener('click', () => openWorks(browse.bangumiId, (r && r.title) || browse.title, sg));
    row.appendChild(bWorks);
    list.appendChild(row);
  }
  box.appendChild(list);
}

async function subscribeGroup(sg) {
  const r = bangumiData || {};
  overlayNotice('订阅中…');
  try {
    const rr = await api.subSubscribe({
      bangumiId: browse.bangumiId,
      subgroupId: sg.subgroupId || '',
      subgroupName: sg.name || '',
      title: r.title || browse.title || '',
      weekday: r.weekday || '',
      season: `${browse.year}${browse.season}`,
    });
    if (rr && rr.ok) {
      overlayNotice(`已订阅：${r.title || browse.title} · ${sg.name || sg.subgroupId}`);
      await refreshSubs();
      renderBangumiBrowse(bangumiData || r);
    } else overlayNotice('订阅失败：' + ((rr && rr.reason) || '未知错误'), true);
  } catch (err) {
    overlayNotice('订阅失败：' + (err && err.message ? err.message : err), true);
  }
}

async function openWorks(bangumiId, title, sg) {
  Object.assign(browse, { level: 'works', bangumiId, title: title || '', subgroupId: sg.subgroupId || '', subgroupName: sg.name || sg.subgroupId || '' });
  worksGroupByLang = false;
  worksLimit = 60;
  overlay.type = 'browse';
  showOverlay();
  overlayNotice('');
  const hasSeason = Boolean(browse.year && browse.season);
  setOverlayTitle([
    hasSeason ? { text: `${browse.year}${browse.season}`, onClick: () => openSeasonBrowse(browse.year, browse.season) } : null,
    { text: title || bangumiId, onClick: () => openBangumi(bangumiId, title) },
    { text: browse.subgroupName, strong: true },
  ].filter(Boolean));
  setOverlayBack(() => openBangumi(bangumiId, title));
  const box = overlayContent();
  box.textContent = '加载作品中…';
  try {
    const r = await api.mikanWorks({ bangumiId, subgroupId: browse.subgroupId, limit: worksLimit });
    if (overlay.type !== 'browse' || browse.level !== 'works') return;
    worksData = r;
    renderWorksBrowse(r);
  } catch (err) {
    if (overlay.type === 'browse' && browse.level === 'works') box.textContent = '加载失败：' + (err && err.message ? err.message : err);
  }
}

async function reloadWorks(limit) {
  worksLimit = limit;
  try {
    const r = await api.mikanWorks({ bangumiId: browse.bangumiId, subgroupId: browse.subgroupId, limit });
    if (overlay.type !== 'browse' || browse.level !== 'works') return;
    worksData = r;
    renderWorksBrowse(r);
  } catch (err) {
    overlayNotice('加载失败：' + (err && err.message ? err.message : err), true);
  }
}

const SUB_LABEL_SHORT = { simp: '简', trad: '繁', multi: '多' };

function renderWorksBrowse(r) {
  if (overlay.type !== 'browse' || browse.level !== 'works') return;
  const box = overlayContent();
  box.textContent = '';
  if (!r || !r.ok) { box.appendChild(el('p', 'hint', (r && r.reason) || '加载失败')); return; }
  const items = r.items || [];
  const counts = r.counts || {
    all: items.length,
    simp: items.filter((w) => (w.subtitle || 'multi') === 'simp').length,
    trad: items.filter((w) => (w.subtitle || 'multi') === 'trad').length,
    multi: items.filter((w) => (w.subtitle || 'multi') === 'multi').length,
  };
  const bar = el('div', 'action-bar');
  bar.style.marginTop = '12px';
  const subscribed = isSubscribedGroup(browse.bangumiId, { subgroupId: browse.subgroupId, name: browse.subgroupName });
  const bSub = el('button', 'btn primary small', subscribed ? '✓ 已订阅本组' : '订阅本组');
  bSub.type = 'button';
  bSub.disabled = subscribed;
  bSub.addEventListener('click', () => subscribeGroup({ subgroupId: browse.subgroupId, name: browse.subgroupName }));
  bar.appendChild(bSub);
  const bGrp = el('button', 'btn small' + (worksGroupByLang ? ' toggled' : ''), worksGroupByLang ? '✓ 按语言分组' : '按语言分组');
  bGrp.type = 'button';
  bGrp.addEventListener('click', () => { worksGroupByLang = !worksGroupByLang; renderWorksBrowse(r); });
  bar.appendChild(bGrp);
  bar.appendChild(el('span', 'spacer'));
  const mkBatch = (key, label, count) => {
    const b = el('button', 'btn small', `${label}下载（${count}）`);
    b.type = 'button';
    b.disabled = count === 0;
    b.addEventListener('click', () => {
      const hashes = items.filter((w) => key === 'all' || (w.subtitle || 'multi') === key).map((w) => w.hash).filter(Boolean);
      directDownload(hashes, `${browse.title} · ${label}（${hashes.length} 个）`);
    });
    bar.appendChild(b);
  };
  mkBatch('all', '全部', counts.all);
  mkBatch('simp', '简中', counts.simp);
  mkBatch('trad', '繁中', counts.trad);
  mkBatch('multi', '多字幕', counts.multi);
  box.appendChild(bar);

  if (items.length === 0) { box.appendChild(el('p', 'hint', '这个字幕组还没有上传作品。')); return; }
  const renderItem = (w) => {
    const row = el('div', 'browse-row');
    const main = el('div', 'browse-row-main');
    const titleLine = el('div', 'pair-title');
    titleLine.appendChild(el('span', 'subpill', SUB_LABEL_SHORT[w.subtitle] || '多'));
    titleLine.appendChild(el('span', '', `[${w.episode || '?'}] ${w.title || ''}`));
    main.appendChild(titleLine);
    main.appendChild(el('div', 'pair-meta', `${w.size || ''} · ${String(w.hash || '').slice(0, 8)}…`));
    row.appendChild(main);
    const b = el('button', 'btn small', '下载');
    b.type = 'button';
    b.addEventListener('click', () => directDownload([w.hash], `${browse.title} 第${w.episode || '?'}集`));
    row.appendChild(b);
    return row;
  };
  if (worksGroupByLang) {
    const buckets = [['simp', '简体'], ['trad', '繁体'], ['multi', '多字幕 / 生肉 / 未知']];
    for (const [key, label] of buckets) {
      const list = items.filter((w) => (w.subtitle || 'multi') === key);
      const t = el('div', 'sub-title', `${label}（${list.length}）`);
      t.style.marginTop = '12px';
      box.appendChild(t);
      if (list.length === 0) box.appendChild(el('div', 'week-empty', '—'));
      for (const w of list) box.appendChild(renderItem(w));
    }
  } else {
    for (const w of items) box.appendChild(renderItem(w));
  }
  if (items.length > 0 && items.length < (r.total || 0)) {
    const more = el('div', 'action-bar');
    const b1 = el('button', 'btn small', `显示更多（已显示 ${items.length} / 共 ${r.total}）`);
    b1.type = 'button';
    b1.addEventListener('click', () => reloadWorks(Math.min(worksLimit + 60, r.total || worksLimit + 60)));
    more.appendChild(b1);
    const b2 = el('button', 'btn small', `显示全部（${r.total}）`);
    b2.type = 'button';
    b2.addEventListener('click', () => reloadWorks(500));
    more.appendChild(b2);
    box.appendChild(more);
  }
}

async function directDownload(hashes, label) {
  const list = (hashes || []).filter(Boolean);
  if (list.length === 0) return;
  overlayNotice('正在提交到下载器…');
  try {
    const r = await api.downloadDirect(list);
    if (r && r.ok) overlayNotice(`已加入下载：${label || (list.length + ' 个')}`);
    else {
      const bad = ((r && r.results) || []).find((x) => !x.added);
      overlayNotice('下载失败：' + ((bad && bad.message) || (r && r.reason) || '未知错误'), true);
    }
  } catch (err) {
    overlayNotice('下载失败：' + (err && err.message ? err.message : err), true);
  }
}

function openSeasonPicker() {
  overlay.type = 'season-picker';
  showOverlay();
  overlayNotice('');
  setOverlayTitle([{ text: '往季浏览', strong: true }]);
  setOverlayBack(null);
  const box = overlayContent();
  box.textContent = '';
  box.appendChild(el('div', 'pair-meta', '选一个年份和季节'));
  const y0 = new Date().getFullYear();
  for (let i = 0; i < 12; i += 1) {
    const y = y0 - i;
    const row = el('div', 'season-picker-row');
    row.appendChild(el('span', 'season-picker-year', String(y)));
    for (const [s, m] of [['冬', '1月'], ['春', '4月'], ['夏', '7月'], ['秋', '10月']]) {
      const b = el('button', 'btn small', `${s}（${m}）`);
      b.type = 'button';
      b.addEventListener('click', () => openSeasonBrowse(y, s));
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

/* ---- 订阅周表 / 静默列表 ---- */

function normWeekdayClient(value) {
  const map = { 日: '周日', 一: '周一', 二: '周二', 三: '周三', 四: '周四', 五: '周五', 六: '周六' };
  const m = String(value || '').match(/[日一二三四五六]/);
  return m ? map[m[0]] : '';
}

function weekItem(s, silent) {
  const div = el('div', 'week-item');
  div.addEventListener('click', () => { if (s.bangumiId) { Object.assign(browse, { year: 0, season: '' }); openBangumi(s.bangumiId, s.title); } });
  div.appendChild(el('div', 'week-item-title', s.title || '(无标题)'));
  const groups = s.subgroups || [];
  if (groups.length === 0) div.appendChild(el('div', 'week-item-sub', '任意字幕组'));
  for (const g of groups) {
    div.appendChild(el('div', 'week-item-sub', `${g.name} · 已到 ${g.lastSeen || 0}${s.peakEpisode ? ' / 全番 ' + s.peakEpisode : ''}`));
  }
  const actions = el('div', 'week-item-actions');
  const bSil = el('button', 'btn small', silent ? '恢复' : '静默');
  bSil.type = 'button';
  bSil.addEventListener('click', async (e) => { e.stopPropagation(); await api.subSilent(s.id, !silent); refreshSubs(); });
  actions.appendChild(bSil);
  const bDel = el('button', 'btn small', '取消订阅');
  bDel.type = 'button';
  bDel.addEventListener('click', async (e) => { e.stopPropagation(); await api.subRemove(s.id); refreshSubs(); });
  actions.appendChild(bDel);
  div.appendChild(actions);
  return div;
}

function renderWeekGrid(subs) {
  const grid = $('subWeek');
  grid.textContent = '';
  const order = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const active = subs.filter((s) => s.status !== 'silent');
  const silent = subs.filter((s) => s.status === 'silent');
  // 空周表和插件一样保留 7 列，每列用横杠占位，不隐藏
  for (const label of order) {
    const col = el('div', 'week-col');
    col.appendChild(el('div', 'week-col-head', label));
    const list = active.filter((s) => normWeekdayClient(s.weekday) === label);
    if (list.length === 0) col.appendChild(el('div', 'week-empty', '—'));
    for (const s of list) col.appendChild(weekItem(s, false));
    grid.appendChild(col);
  }
  if (subs.length === 0) {
    grid.appendChild(el('p', 'hint', '还没有订阅。点右上角「当季浏览」或「往季浏览」找番剧订阅。'));
  } else if (active.length === 0) {
    grid.appendChild(el('p', 'hint', '所有订阅都被静默了，见下方列表。'));
  }
  const sw = $('silentWrap');
  const sl = $('silentList');
  sl.textContent = '';
  if (silent.length === 0) sw.classList.add('hidden');
  else {
    sw.classList.remove('hidden');
    $('silentTitle').textContent = `已静默（${silent.length}）—— 已从周表收起，仍会收到更新`;
    for (const s of silent) sl.appendChild(weekItem(s, true));
  }
}

async function refreshSubs() {
  try {
    const r = await api.subSchedule();
    if (!r || !r.ok) return;
    subsCache = r.subscriptions || [];
    renderWeekGrid(subsCache);
  } catch (err) {
    setMsg('subMsg', '刷新订阅失败：' + (err && err.message ? err.message : err), true);
  }
}

/* ---- 订阅更新：横幅 + 弹层（插件的 UpdateBanner / 新集更新 / 更新检查） ---- */

let updateStatus = { count: 0, titles: [], details: [], checkedAt: '' };

function applyUpdateStatus(d) {
  updateStatus = {
    count: d && d.count !== undefined ? d.count : (((d && (d.details || d.updates)) || []).length),
    titles: (d && d.titles) || [],
    details: (d && (d.details || d.updates)) || [],
    checkedAt: (d && (d.checkedAt || d.at)) || '',
  };
  renderUpdateBanner();
}

function renderUpdateBanner() {
  const box = $('updateBanner');
  if (!box) return;
  box.textContent = '';
  const count = updateStatus.count || 0;
  const titles = updateStatus.titles || [];
  const level = count === 0 ? 'none' : (count <= 2 ? 'few' : 'many');
  box.className = 'update-banner ' + level;
  let text;
  if (count === 0) text = '暂无订阅更新';
  else if (count <= 2) text = '您订阅的 ' + titles.slice(0, 2).map((t) => '《' + t + '》').join('、') + ' 有更新';
  else text = '您订阅的 ' + count + ' 部番剧有更新';
  box.title = count === 0 ? text : text + '（点击查看详情）';
  box.appendChild(el('span', 'update-dot'));
  box.appendChild(el('span', 'update-text', text));
  box.onclick = count === 0 ? null : openUpdatesDialog;
  box.style.cursor = count === 0 ? 'default' : 'pointer';
}

async function refreshUpdates() {
  try {
    const r = await api.updatesStatus();
    if (!r || !r.ok) return;
    applyUpdateStatus(r);
  } catch { /* ignore */ }
}

function updateEpisodeRow(u, e) {
  const row = el('div', 'browse-row');
  const main = el('div', 'browse-row-main');
  main.appendChild(el('div', 'pair-title', e.title || `第${e.episode}集`));
  main.appendChild(el('div', 'pair-meta', `${e.size || ''}${e.size && e.hash ? ' · ' : ''}${String(e.hash || '').slice(0, 8)}${e.hash ? '…' : ''}`));
  row.appendChild(main);
  const b = el('button', 'btn small', '下载');
  b.type = 'button';
  b.addEventListener('click', () => directDownload([e.hash], `${u.title || ''} 第${e.episode}集`));
  row.appendChild(b);
  return row;
}

function renderUpdateDetails(details, options = {}) {
  const box = overlayContent();
  box.textContent = '';
  const list = details || [];
  if (list.length === 0) {
    box.appendChild(el('p', 'hint', options.emptyText || '暂无新集。'));
    return;
  }
  for (const u of list) {
    const sec = el('div', 'update-sec');
    const head = el('div', 'update-head');
    head.appendChild(el('strong', '', `${u.title || ''} · ${u.subgroupName || ''}`));
    if (options.showSeen && (u.lastSeen !== undefined || u.peak)) {
      head.appendChild(el('span', 'pair-meta', `已到 ${u.lastSeen || 0}${u.peak ? ` / 全番 ${u.peak}` : ''}`));
    }
    sec.appendChild(head);
    for (const e of u.episodes || []) sec.appendChild(updateEpisodeRow(u, e));
    box.appendChild(sec);
  }
}

function openUpdatesDialog() {
  overlay.type = 'updates';
  overlay.data = null;
  showOverlay();
  overlayNotice('');
  setOverlayTitle([{ text: '新集更新', strong: true }]);
  setOverlayBack(null);
  renderUpdateDetails(updateStatus.details, { showSeen: true, emptyText: '暂无新集。' });
  const box = overlayContent();
  const actions = el('div', 'action-bar');
  actions.style.justifyContent = 'flex-end';
  const bHang = el('button', 'btn small', '暂时挂起');
  bHang.type = 'button';
  bHang.addEventListener('click', closeOverlay);
  actions.appendChild(bHang);
  const bAck = el('button', 'btn primary small', '我知道了');
  bAck.type = 'button';
  bAck.addEventListener('click', async () => {
    overlayNotice('处理中…');
    try {
      const r = await api.updatesAck();
      if (r && r.ok) {
        closeOverlay();
        await refreshUpdates();
        await refreshSubs();
        setMsg('subMsg', `已读 ${r.acked || 0} 条`);
      } else overlayNotice('操作失败：' + ((r && r.reason) || '未知错误'), true);
    } catch (err) {
      overlayNotice('操作失败：' + (err && err.message ? err.message : err), true);
    }
  });
  actions.appendChild(bAck);
  box.appendChild(actions);
}

async function doCheckUpdates() {
  setMsg('subMsg', '检查中…（可能要几十秒）');
  try {
    const r = await api.updatesCheck();
    if (!r || !r.ok) { setMsg('subMsg', '检查失败：' + ((r && r.reason) || '未知错误'), true); return; }
    setMsg('subMsg', '');
    overlay.type = 'check';
    overlay.data = null;
    showOverlay();
    overlayNotice('');
    setOverlayTitle([{ text: '更新检查', strong: true }]);
    setOverlayBack(null);
    renderUpdateDetails(r.updates || [], { showSeen: false, emptyText: '没有新集。' });
    await refreshUpdates();
    await refreshSubs();
  } catch (err) {
    setMsg('subMsg', '检查失败：' + (err && err.message ? err.message : err), true);
  }
}

/* ---- 搜索 ---- */

function availableSearchSources() {
  // 还没探测过：返回 null（界面显示“正在检测可用源…”）
  if (!statusData) return null;
  const byId = new Map((statusData.sources || []).map((s) => [s.id, s]));
  return sourceList.filter((s) => {
    const st = byId.get(s.id);
    return Boolean(st && st.ok);
  });
}

function renderSearchSourceOptions() {
  const sel = $('searchSource');
  const btn = $('searchBtn');
  const prev = sel.value || 'mikan';
  sel.textContent = '';
  const avail = availableSearchSources();
  const placeholder = (text) => {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = text;
    sel.appendChild(o);
    sel.disabled = true;
    btn.disabled = true;
  };
  if (avail === null) {
    placeholder('正在检测可用源…');
    renderSearchFilters();
    return;
  }
  if (avail.length === 0) {
    placeholder('没有可用源');
    renderSearchFilters();
    $('searchHint').textContent = '当前没有可用的搜索源：可先在「设置」里配置代理 / 镜像，再点「刷新状态」重试。';
    return;
  }
  sel.disabled = false;
  btn.disabled = false;
  for (const s of avail) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.label || s.id;
    sel.appendChild(o);
  }
  const pick = avail.some((s) => s.id === prev) ? prev : avail[0].id;
  sel.value = pick;
  renderSearchFilters();
}

function renderSearchFilters() {
  const box = $('searchFilters');
  box.textContent = '';
  const src = sourceList.find((s) => s.id === $('searchSource').value);
  if (!src) {
    $('searchHint').textContent = '';
    $('searchWithHashWrap').style.display = 'none';
    return;
  }
  $('searchHint').textContent = src.needsProxy ? '提示：这个源通常需要代理；可以在「设置」里填代理地址，或在源镜像里填自定义镜像。' : '';
  // 「nyaa 取 hash」只在切到 nyaa 源时出现
  $('searchWithHashWrap').style.display = src.id === 'nyaa' ? '' : 'none';
  for (const key of src.filters || []) {
    const label = (src.filterLabels && src.filterLabels[key]) || FILTER_LABELS[key] || key;
    const options = (src.filterOptions || {})[key];
    let control;
    if (Array.isArray(options) && options.length) {
      control = document.createElement('select');
      control.className = 'input filter-control';
      control.dataset.key = key;
      const all = document.createElement('option');
      all.value = '';
      all.textContent = label + '：全部';
      control.appendChild(all);
      for (const o of options) {
        const opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label || o.value;
        control.appendChild(opt);
      }
    } else {
      control = document.createElement('input');
      control.className = 'input filter-control';
      control.dataset.key = key;
      control.placeholder = label;
      control.style.width = '120px';
    }
    box.appendChild(control);
  }
}

/* ---- 搜索：检索结果在弹层窗口里显示（插件的方式） ---- */

async function doSearch() {
  const q = $('searchKeyword').value.trim();
  if (!q) { setMsg('searchMsg', '请输入关键词', true); return; }
  const sel = $('searchSource');
  const src = sourceList.find((s) => s.id === sel.value);
  if (!src || sel.disabled) {
    setMsg('searchMsg', '当前没有可用的搜索源，请先配置网络 / 镜像并刷新状态', true);
    return;
  }
  const st = statusData ? (statusData.sources || []).find((s) => s.id === src.id) : null;
  if (statusData && (!st || !st.ok)) {
    setMsg('searchMsg', `源「${src.label || src.id}」当前不可用，请刷新状态或换一个源`, true);
    refreshStatus(true);
    return;
  }
  const filters = {};
  document.querySelectorAll('#searchFilters .filter-control').forEach((node) => {
    const v = String(node.value || '').trim();
    if (v) filters[node.dataset.key] = v;
  });
  setMsg('searchMsg', '搜索中…');
  try {
    const r = await api.sourcesSearch({
      source: src.id,
      keyword: q,
      filters,
      limit: Number($('searchLimit').value) || 20,
      withHash: src.id === 'nyaa' && $('searchWithHash').checked,
    });
    if (!r || !r.ok) { setMsg('searchMsg', (r && r.reason) || '搜索失败', true); return; }
    setMsg('searchMsg', '');
    openSearchOverlay(r);
  } catch (err) {
    setMsg('searchMsg', '搜索失败：' + (err && err.message ? err.message : err), true);
  }
}

function openSearchOverlay(r) {
  overlay.type = 'search';
  overlay.data = r;
  srcShowing = 30;
  showOverlay();
  overlayNotice('');
  setOverlayTitle([{ text: `资源搜索 · ${r.query || ''}${r.usedTerm ? ' → ' + r.usedTerm : ''}`, strong: true }]);
  setOverlayBack(null);
  renderSearchOverlay();
}

function renderSearchOverlay() {
  if (overlay.type !== 'search' || !overlay.data) return;
  const r = overlay.data;
  const items = r.items || [];
  const box = overlayContent();
  box.textContent = '';
  box.appendChild(el('div', 'pair-meta', `来源：${r.source || '—'} · 共 ${r.total || items.length} 条${r.reason ? ' · ' + r.reason : ''}`));
  if (items.length === 0) { box.appendChild(el('p', 'hint', '没有结果。换个关键词，或换一个源试试。')); return; }
  const list = el('div', 'browse-list');
  list.style.marginTop = '8px';
  for (const it of items.slice(0, srcShowing)) {
    const row = el('div', 'browse-row');
    row.style.cursor = 'default';
    const main = el('div', 'browse-row-main');
    main.appendChild(el('div', 'pair-title', it.title || '(无标题)'));
    const meta = [];
    if (it.source) meta.push('[' + it.source + (it.provider ? '/' + it.provider : '') + ']');
    if (it.publisher) meta.push(it.publisher);
    if (it.episode) meta.push('第' + it.episode + '集');
    if (it.size) meta.push(fmtBytes(it.size));
    if (it.date) meta.push(String(it.date).slice(0, 10));
    if (it.seeders) meta.push('做种 ' + it.seeders);
    if (it.hash) meta.push(it.hash.slice(0, 12) + '…');
    main.appendChild(el('div', 'pair-meta', meta.join(' · ')));
    if (it.magnet) main.appendChild(el('div', 'pair-subs', it.magnet));
    row.appendChild(main);
    if (it.magnet) {
      const bc = el('button', 'btn small', '复制磁链');
      bc.type = 'button';
      bc.addEventListener('click', async () => {
        const rr = await api.copyText(it.magnet);
        overlayNotice(rr && rr.ok ? '已复制磁链' : '复制失败', !(rr && rr.ok));
      });
      row.appendChild(bc);
    }
    if (it.hash) {
      const bo = el('button', 'btn primary small', '加入点单');
      bo.type = 'button';
      bo.addEventListener('click', () => addToOrder(it));
      row.appendChild(bo);
    }
    list.appendChild(row);
  }
  box.appendChild(list);
  if (items.length > srcShowing) {
    const bar = el('div', 'action-bar');
    const b1 = el('button', 'btn small', `显示更多（已显示 ${Math.min(srcShowing, items.length)} / ${r.total || items.length}）`);
    b1.type = 'button';
    b1.addEventListener('click', () => { srcShowing += 30; renderSearchOverlay(); });
    bar.appendChild(b1);
    const b2 = el('button', 'btn small', `显示全部（${r.total || items.length}）`);
    b2.type = 'button';
    b2.addEventListener('click', () => { srcShowing = items.length; renderSearchOverlay(); });
    bar.appendChild(b2);
    box.appendChild(bar);
  }
}

/* ---- Agent（AI 交互，参照 DeepSeek 网页端：多轮对话 / 流式输出 / 深度思考 / 工具卡片 + 人工确认） ---- */

const agent = {
  settings: null,
  chats: [],
  conv: null,
  runId: '',
  streaming: false,
  live: null,
  pendingConfirms: new Map(),
  renderPending: false,
};

const AGENT_TOOL_LABELS = {
  mikan_status: '查看状态',
  mikan_ops: '维护操作（配置 / 索引 / 媒体库 / 对齐）',
  mikan_browse: '浏览蜜柑',
  mikan_subscribe: '订阅字幕组',
  mikan_unsubscribe: '取消订阅',
  mikan_order: '加入点单',
  mikan_resolve_names: '名称转换（查别名）',
  mikan_check_updates: '检查订阅更新',
  mikan_download: '直接下载',
  mikan_mkv: '字幕 / 封面压制',
  mikan_bili: 'B 站缓存转换',
  source_search: '资源搜索',
};

function agentEscape(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function agentMaskSecrets(value, depth = 0) {
  if (depth > 8) return value;
  if (Array.isArray(value)) return value.map((v) => agentMaskSecrets(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = /password|passwd|secret|token|api[-_]?key|authorization/i.test(k) ? '***' : agentMaskSecrets(v, depth + 1);
    }
    return out;
  }
  return value;
}

function agentInlineMd(escaped) {
  const ph = [];
  const stash = (html) => { ph.push(html); return '\u0001' + (ph.length - 1) + '\u0001'; };
  let s = String(escaped || '').replace(/`([^`\n]+)`/g, (m, c) => stash('<code>' + c + '</code>'));
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, t, u) => stash('<a href="' + u + '" data-href="' + u + '">' + t + '</a>'));
  s = s.replace(/\u0001(\d+)\u0001/g, (m, i) => ph[Number(i)] || '');
  return s;
}

function agentMarkdown(raw) {
  const blocks = [];
  const rest = String(raw || '').replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (m, lang, code) => {
    blocks.push({ lang: lang || '', code });
    return '\n@@AGENTCODE' + (blocks.length - 1) + '@@\n';
  });
  const lines = agentEscape(rest).split(/\r?\n/);
  const out = [];
  let list = null;
  let para = [];
  const flushPara = () => {
    if (para.length) { out.push('<p>' + para.map(agentInlineMd).join('<br>') + '</p>'); para = []; }
  };
  const flushList = () => {
    if (list) { out.push('<' + list.tag + '>' + list.items.map((it) => '<li>' + agentInlineMd(it) + '</li>').join('') + '</' + list.tag + '>'); list = null; }
  };
  for (const line of lines) {
    const cm = line.match(/^@@AGENTCODE(\d+)@@$/);
    if (cm) {
      flushPara(); flushList();
      const b = blocks[Number(cm[1])];
      out.push('<pre class="agent-code"><code>' + agentEscape(b ? b.code : '') + '</code></pre>');
      continue;
    }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    let m = line.match(/^(#{1,4})\s+(.*)$/);
    if (m) {
      flushPara(); flushList();
      const lv = Math.min(4, m[1].length + 2);
      out.push('<h' + lv + ' class="agent-h">' + agentInlineMd(m[2]) + '</h' + lv + '>');
      continue;
    }
    m = line.match(/^\s*[-*]\s+(.*)$/);
    if (m) {
      flushPara();
      if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; }
      list.items.push(m[1]); continue;
    }
    m = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (m) {
      flushPara();
      if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; }
      list.items.push(m[1]); continue;
    }
    if (list) { list.items[list.items.length - 1] += ' ' + line.trim(); continue; }
    para.push(line);
  }
  flushPara(); flushList();
  return out.join('');
}

function agentToolStatus(tc, resultMsg) {
  if (resultMsg && resultMsg.meta) {
    if (resultMsg.meta.denied) return ['已拒绝', 'denied'];
    if (resultMsg.meta.ok) return ['完成', 'ok'];
    return ['失败', 'fail'];
  }
  for (const p of agent.pendingConfirms.values()) if (p.toolCallId === tc.id) return ['等待确认', 'warn'];
  return agent.streaming ? ['执行中…', 'pending'] : ['等待结果', 'pending'];
}

function agentToolCard(tc, resultMsg) {
  const [statusText, statusCls] = agentToolStatus(tc, resultMsg);
  const label = AGENT_TOOL_LABELS[tc.name] || tc.name;
  let parsed = null;
  try { parsed = JSON.parse(tc.arguments || '{}'); } catch { /* raw */ }
  const argLine = JSON.stringify(agentMaskSecrets(parsed === null ? tc.arguments : parsed));
  const card = el('div', 'agent-toolcard');
  const det = document.createElement('details');
  det.className = 'agent-tool-details';
  const sum = document.createElement('summary');
  sum.className = 'agent-tool-summary';
  sum.innerHTML = '<span class="agent-tool-ico">🔧</span>'
    + '<span class="agent-tool-name">' + agentEscape(label) + '</span>'
    + '<span class="agent-tool-arg">' + agentEscape(argLine.length > 90 ? argLine.slice(0, 90) + '…' : argLine) + '</span>'
    + '<span class="agent-tool-status ' + statusCls + '">' + agentEscape(statusText) + '</span>';
  det.appendChild(sum);
  const body = el('div', 'agent-tool-body');
  body.appendChild(el('div', 'agent-tool-sub', '工具：' + tc.name + ' · 调用参数'));
  const pre1 = el('pre', 'agent-tool-pre');
  pre1.textContent = JSON.stringify(agentMaskSecrets(parsed === null ? { raw: tc.arguments } : parsed), null, 2);
  body.appendChild(pre1);
  if (resultMsg && resultMsg.meta && resultMsg.meta.preview) {
    body.appendChild(el('div', 'agent-tool-sub', '执行结果'));
    const pre2 = el('pre', 'agent-tool-pre');
    pre2.textContent = resultMsg.meta.preview;
    body.appendChild(pre2);
  }
  det.appendChild(body);
  card.appendChild(det);
  return card;
}

function agentAssistantRow(msg, toolResults) {
  const row = el('div', 'agent-msg assistant');
  row.appendChild(el('div', 'agent-avatar', '✦'));
  const body = el('div', 'agent-body');
  if (msg.error) {
    const errBox = el('div', 'agent-error', '请求失败：' + msg.error);
    body.appendChild(errBox);
  } else {
    if (msg.reasoning) {
      const det = document.createElement('details');
      det.className = 'agent-reasoning';
      det.appendChild(el('summary', 'agent-reasoning-sum', '已深度思考'));
      const rt = el('div', 'agent-reasoning-text', msg.reasoning);
      rt.style.whiteSpace = 'pre-wrap';
      det.appendChild(rt);
      body.appendChild(det);
    }
    if (msg.content) {
      const md = el('div', 'agent-md');
      md.innerHTML = agentMarkdown(msg.content);
      body.appendChild(md);
    }
    if (Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) body.appendChild(agentToolCard(tc, toolResults.get(tc.id)));
    }
  }
  row.appendChild(body);
  return row;
}

function agentConfirmCard(p) {
  const card = el('div', 'agent-confirm');
  card.appendChild(el('div', 'agent-confirm-title', '需要你确认：' + (AGENT_TOOL_LABELS[p.name] || p.name) + '（' + p.name + '）'));
  card.appendChild(el('div', 'agent-confirm-desc', 'Agent 请求执行写操作。只有你点「允许执行」后才会真正改动数据；点「拒绝」不会改变任何东西。'));
  const pre = document.createElement('pre');
  pre.className = 'agent-confirm-args';
  pre.textContent = JSON.stringify(agentMaskSecrets(p.args || {}), null, 2);
  card.appendChild(pre);
  const row = el('div', 'agent-confirm-btnrow');
  const allow = el('button', 'btn primary small', '允许执行');
  allow.type = 'button';
  allow.addEventListener('click', () => agentRespondConfirm(p.id, true));
  const deny = el('button', 'btn small', '拒绝');
  deny.type = 'button';
  deny.addEventListener('click', () => agentRespondConfirm(p.id, false));
  row.appendChild(allow); row.appendChild(deny);
  card.appendChild(row);
  return card;
}

function renderAgentConversation() {
  const box = $('agentMessages');
  if (!box) return;
  const conv = agent.conv;
  const msgs = (conv && Array.isArray(conv.messages)) ? conv.messages : [];
  const toolResults = new Map();
  for (const m of msgs) if (m && m.role === 'tool') toolResults.set(m.tool_call_id, m);
  box.textContent = '';
  if (msgs.length === 0 && !agent.live) {
    const empty = el('div', 'agent-empty');
    empty.innerHTML = '<div class="agent-empty-logo">✦</div>'
      + '<div class="agent-empty-title">我是 Agent，有什么可以帮你？</div>'
      + '<div class="agent-empty-sub">搜番、看订阅更新、找资源、加点单、整理媒体库…都可以让我来做；涉及修改的操作会先请你确认。</div>';
    const sugs = el('div', 'agent-sugs');
    for (const t of ['今天订阅有哪些更新？', '帮我搜一部本季新番', '看看我的点单里有什么']) {
      const b = el('button', 'agent-sug', t);
      b.type = 'button';
      b.addEventListener('click', () => { $('agentInput').value = t; $('agentInput').focus(); });
      sugs.appendChild(b);
    }
    empty.appendChild(sugs);
    box.appendChild(empty);
  } else {
    for (const m of msgs) {
      if (!m || !m.role) continue;
      if (m.role === 'user') {
        const row = el('div', 'agent-msg user');
        const bubble = el('div', 'agent-bubble user-bubble', m.content);
        bubble.style.whiteSpace = 'pre-wrap';
        row.appendChild(bubble);
        box.appendChild(row);
      } else if (m.role === 'assistant') {
        box.appendChild(agentAssistantRow(m, toolResults));
      }
    }
    if (agent.live) box.appendChild(agentAssistantRow(agent.live, toolResults));
  }
  for (const p of agent.pendingConfirms.values()) box.appendChild(agentConfirmCard(p));
  box.scrollTop = box.scrollHeight;
}

function agentScheduleRender() {
  if (agent.renderPending) return;
  agent.renderPending = true;
  requestAnimationFrame(() => {
    agent.renderPending = false;
    renderAgentConversation();
  });
}

function setAgentNotice(text, isErr) {
  const n = $('agentNotice');
  if (!n) return;
  n.textContent = text || '';
  n.classList.toggle('error', Boolean(isErr));
}

function renderAgentModelLabel() {
  const n = $('agentModelLabel');
  if (!n) return;
  const s = agent.settings;
  if (!s) { n.textContent = '未配置模型'; n.title = ''; return; }
  const base = String(s.baseUrl || '');
  const local = /^http:\/\/(127\.0\.0\.1|localhost)/i.test(base);
  if (!s.hasKey && !local) n.textContent = '未配置 Key · ' + (s.model || '未填模型');
  else n.textContent = (s.model || '未填模型') + (s.toolsEnabled === false ? ' · 工具关闭' : '');
  n.title = base;
  updateAgentOnboard();
}

function agentConfigured(s) {
  const x = s || agent.settings || {};
  const local = /^http:\/\/(127\.0\.0\.1|localhost)/i.test(x.baseUrl || '');
  return Boolean(x.baseUrl && x.model && (x.hasKey || local));
}

function updateAgentOnboard() {
  const box = $('agentOnboard');
  if (!box) return;
  const ok = agentConfigured(agent.settings);
  box.classList.toggle('hidden', ok);
  const input = $('agentInput');
  if (input && !agent.streaming) input.placeholder = ok ? '给 Agent 发消息…（Enter 发送，Shift+Enter 换行）' : '请先配置模型，再开始对话';
}

function updateAgentButtons() {
  const send = $('agentSendBtn');
  const stop = $('agentStopBtn');
  if (!send || !stop) return;
  const busy = agent.streaming;
  send.disabled = busy;
  stop.classList.toggle('hidden', !busy);
  const sel = $('agentConvSelect');
  if (sel) sel.disabled = busy || agent.chats.length === 0;
  $('agentNewBtn').disabled = busy;
  $('agentDeleteBtn').disabled = busy || !agent.conv;
}

async function refreshAgentChats(selectId) {
  let r;
  try { r = await api.aiChatsList(); } catch { return; }
  if (!r || !r.ok) return;
  agent.chats = r.chats || [];
  const sel = $('agentConvSelect');
  if (!sel) return;
  sel.textContent = '';
  for (const c of agent.chats) {
    const o = document.createElement('option');
    o.value = c.id;
    o.textContent = (c.title || '新对话') + (c.messageCount ? '' : '（空）');
    sel.appendChild(o);
  }
  if (agent.chats.length === 0) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = '没有对话';
    sel.appendChild(o);
  }
  if (selectId) sel.value = selectId;
  else if (agent.conv) sel.value = agent.conv.id;
}

async function agentReloadConversation(id) {
  if (!id) { agent.conv = null; renderAgentConversation(); return; }
  const r = await api.aiChatGet(id);
  if (r && r.ok) {
    agent.conv = r.conversation;
    agent.pendingConfirms.clear();
    agent.live = null;
    renderAgentConversation();
    updateAgentButtons();
  }
}

async function loadAgentSettings() {
  try {
    const r = await api.aiSettingsGet();
    if (r && r.ok) { agent.settings = r.settings; renderAgentModelLabel(); }
  } catch { /* ignore */ }
}

async function agentNewConversation() {
  if (agent.streaming) { setAgentNotice('正在生成中，请先停止生成', true); return; }
  const r = await api.aiChatCreate();
  if (!r || !r.ok) { setAgentNotice((r && r.reason) || '新建对话失败', true); return; }
  await refreshAgentChats(r.conversation.id);
  await agentReloadConversation(r.conversation.id);
  setAgentNotice('');
  $('agentInput').focus();
}

async function agentDeleteConversation() {
  if (agent.streaming) { setAgentNotice('正在生成中，请先停止生成', true); return; }
  const conv = agent.conv;
  if (!conv) return;
  if (Array.isArray(conv.messages) && conv.messages.length > 0) {
    if (!window.confirm('删除这个对话？删除后不可恢复。')) return;
  }
  const r = await api.aiChatDelete(conv.id);
  if (!r || !r.ok) { setAgentNotice((r && r.reason) || '删除失败', true); return; }
  agent.conv = null;
  const list = await api.aiChatsList();
  let target = list && list.ok && list.chats && list.chats[0] ? list.chats[0].id : '';
  if (!target) {
    const c = await api.aiChatCreate();
    target = c && c.conversation ? c.conversation.id : '';
  }
  await refreshAgentChats(target);
  await agentReloadConversation(target);
  setAgentNotice('');
}

async function agentRespondConfirm(id, allow) {
  let r;
  try { r = await api.aiConfirm({ id, allow }); } catch (err) { r = { ok: false, reason: String(err) }; }
  if (!r || !r.ok) { setAgentNotice((r && r.reason) || '确认失败', true); return; }
  agent.pendingConfirms.delete(id);
  agentScheduleRender();
}

async function agentSend() {
  if (agent.streaming) return;
  const input = $('agentInput');
  const text = input.value.trim();
  if (!text) return;
  if (!agent.conv) { await agentNewConversation(); if (!agent.conv) return; }
  const s = agent.settings || {};
  const local = /^http:\/\/(127\.0\.0\.1|localhost)/i.test(s.baseUrl || '');
  if (!s.baseUrl || !s.model || (!s.hasKey && !local)) {
    setAgentNotice('请先点击「模型设置」配置 API 地址、Key 和模型', true);
    openAgentSettings();
    return;
  }
  setAgentNotice('');
  input.value = '';
  if (!Array.isArray(agent.conv.messages)) agent.conv.messages = [];
  agent.conv.messages.push({ id: 'local_' + Date.now(), role: 'user', content: text });
  agent.streaming = true;
  agent.runId = '';
  agent.live = null;
  renderAgentConversation();
  updateAgentButtons();
  let r;
  try { r = await api.aiSend({ convId: agent.conv.id, text }); } catch (err) { r = { ok: false, reason: err && err.message ? err.message : String(err) }; }
  if (!r || !r.ok) {
    agent.streaming = false;
    agent.runId = '';
    if (agent.conv) agent.conv.messages = (agent.conv.messages || []).filter((m) => !(m.id && String(m.id).startsWith('local_')));
    setAgentNotice((r && r.reason) || '发送失败', true);
    renderAgentConversation();
    updateAgentButtons();
    if (r && r.needSettings) openAgentSettings();
    return;
  }
  if (agent.streaming && !agent.runId) agent.runId = r.runId;
  updateAgentButtons();
}

function handleAiEvent(ev) {
  if (!ev || !ev.type) return;
  if (ev.type === 'chat-updated') { refreshAgentChats(ev.convId); return; }
  if (!agent.conv || ev.convId !== agent.conv.id) return;
  switch (ev.type) {
    case 'assistant-start':
      agent.streaming = true;
      if (ev.runId) agent.runId = ev.runId;
      agent.live = { id: ev.msgId, role: 'assistant', content: '', reasoning: '', tool_calls: [] };
      agentScheduleRender();
      updateAgentButtons();
      break;
    case 'delta':
      if (agent.live && agent.live.id === ev.msgId) {
        if (ev.kind === 'reasoning') agent.live.reasoning += (ev.text || '');
        else agent.live.content += (ev.text || '');
        agentScheduleRender();
      }
      break;
    case 'assistant-complete':
      if (ev.msg) {
        const exists = agent.conv.messages.some((m) => m && m.id === ev.msg.id);
        if (!exists) agent.conv.messages.push(ev.msg);
      }
      if (agent.live && ev.msg && agent.live.id === ev.msg.id) agent.live = null;
      agentScheduleRender();
      break;
    case 'confirm-request':
      agent.pendingConfirms.set(ev.id, ev);
      setAgentNotice('Agent 请求执行写操作，请在下方确认');
      agentScheduleRender();
      break;
    case 'confirm-resolved':
      agent.pendingConfirms.delete(ev.id);
      agentScheduleRender();
      break;
    case 'tool-result': {
      for (const [id, p] of [...agent.pendingConfirms.entries()]) if (p.toolCallId === ev.toolCallId) agent.pendingConfirms.delete(id);
      if (!agent.conv.messages.some((m) => m && m.role === 'tool' && m.tool_call_id === ev.toolCallId)) {
        agent.conv.messages.push({
          role: 'tool', id: 'live_tool_' + ev.toolCallId, tool_call_id: ev.toolCallId, name: ev.name,
          meta: { ok: ev.ok, denied: ev.denied, preview: ev.preview },
        });
      }
      agentScheduleRender();
      break;
    }
    case 'error':
      setAgentNotice(ev.message || '请求失败', true);
      break;
    case 'done': {
      agent.streaming = false;
      agent.runId = '';
      agent.live = null;
      agent.pendingConfirms.clear();
      updateAgentButtons();
      const cid = agent.conv ? agent.conv.id : '';
      if (cid && ev.convId === cid) {
        api.aiChatGet(cid).then((r) => {
          if (r && r.ok && agent.conv && agent.conv.id === cid && !agent.streaming) {
            agent.conv = r.conversation;
            renderAgentConversation();
          }
        }).catch(() => {});
        refreshAgentChats(cid);
      }
      // Agent 的写操作（经人工确认）可能改了订阅 / 点单 / 更新，刷新常用页面数据
      try { refreshSubs(); refreshUpdates(); refreshOrder(); } catch { /* ignore */ }
      if (ev.aborted) setAgentNotice('已停止生成');
      else if (ev.ok) setAgentNotice('');
      else setAgentNotice(ev.error || '生成失败', true);
      break;
    }
    default: break;
  }
}

async function openAgentSettings() {
  await loadAgentSettings();
  const s = agent.settings || {};
  overlay.type = 'ai-settings';
  overlay.data = null;
  showOverlay();
  overlayNotice('');
  setOverlayTitle([{ text: '模型设置（OpenAI 兼容）', strong: true }]);
  setOverlayBack(null);
  const box = overlayContent();
  box.textContent = '';
  const makeField = (labelText, node) => {
    const wrap = el('div', 'agent-field');
    const lab = el('label', 'lbl', labelText);
    wrap.appendChild(lab);
    wrap.appendChild(node);
    return wrap;
  };
  const sel = document.createElement('select');
  sel.id = 'aiProviderSel'; sel.className = 'input';
  for (const p of (s.presets || [])) {
    const o = document.createElement('option'); o.value = p.id; o.textContent = p.label; sel.appendChild(o);
  }
  sel.value = s.provider || 'deepseek';
  const base = document.createElement('input');
  base.id = 'aiBaseUrl'; base.className = 'input'; base.value = s.baseUrl || '';
  base.placeholder = '例如 https://api.deepseek.com/v1'; base.spellcheck = false;
  const model = document.createElement('input');
  model.id = 'aiModel'; model.className = 'input'; model.value = s.model || '';
  model.placeholder = '例如 deepseek-chat'; model.spellcheck = false;
  const key = document.createElement('input');
  key.id = 'aiApiKey'; key.className = 'input'; key.type = 'password'; key.autocomplete = 'off'; key.spellcheck = false;
  key.placeholder = s.hasKey ? '已保存（留空则保持不变）' : '请输入 API Key';
  const proxy = document.createElement('input');
  proxy.id = 'aiProxy'; proxy.className = 'input'; proxy.value = s.proxy || ''; proxy.spellcheck = false;
  proxy.placeholder = '可选，例如 http://127.0.0.1:7890（访问 GPT / Gemini 时可能需要）';
  const toolsRow = el('label', 'lbl agent-toolsrow');
  const toolsCb = document.createElement('input');
  toolsCb.type = 'checkbox'; toolsCb.id = 'aiToolsEnabled'; toolsCb.checked = s.toolsEnabled !== false;
  toolsRow.appendChild(toolsCb);
  toolsRow.appendChild(el('span', '', ' 允许 Agent 调用工具（需要模型支持 function calling；纯推理模型可关闭）'));
  box.appendChild(makeField('服务商预设', sel));
  box.appendChild(makeField('API 地址（Base URL，支持任意 OpenAI 兼容接口）', base));
  box.appendChild(makeField('模型名', model));
  box.appendChild(makeField('API Key', key));
  box.appendChild(makeField('代理（可选）', proxy));
  box.appendChild(makeField('工具', toolsRow));
  const btns = el('div', 'action-bar');
  const testBtn = el('button', 'btn small', '测试连接'); testBtn.type = 'button'; testBtn.id = 'aiTestBtn';
  const saveBtn = el('button', 'btn primary small', '保存'); saveBtn.type = 'button'; saveBtn.id = 'aiSaveBtn';
  btns.appendChild(testBtn); btns.appendChild(saveBtn);
  box.appendChild(btns);
  const msg = el('div', 'msg', '');
  msg.id = 'aiCfgMsg';
  box.appendChild(msg);
  box.appendChild(el('p', 'hint', 'API Key 只保存在本机（Windows 上用系统凭据加密），不会回传页面、不会写入对话记录或日志。'));
  const collect = () => ({
    provider: sel.value, baseUrl: base.value.trim(), model: model.value.trim(),
    apiKey: key.value.trim(), proxy: proxy.value.trim(), toolsEnabled: toolsCb.checked,
  });
  sel.addEventListener('change', () => {
    const p = (s.presets || []).find((x) => x.id === sel.value);
    if (p) { if (p.baseUrl) base.value = p.baseUrl; if (p.model) model.value = p.model; }
  });
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    msg.classList.remove('error');
    msg.textContent = '测试中…';
    try {
      const rr = await api.aiSettingsTest(collect());
      msg.textContent = (rr && rr.ok) ? (rr.message || '连接成功') : ((rr && rr.reason) || '连接失败');
      msg.classList.toggle('error', !(rr && rr.ok));
    } catch (err) {
      msg.textContent = '测试失败：' + (err && err.message ? err.message : String(err));
      msg.classList.add('error');
    } finally { testBtn.disabled = false; }
  });
  saveBtn.addEventListener('click', async () => {
    const form = collect();
    if (form.apiKey === '') delete form.apiKey;
    saveBtn.disabled = true;
    try {
      const rr = await api.aiSettingsSave(form);
      if (rr && rr.ok) {
        agent.settings = rr.settings;
        renderAgentModelLabel();
        closeOverlay();
        setAgentNotice('模型设置已保存');
      } else {
        msg.textContent = (rr && rr.reason) || '保存失败';
        msg.classList.add('error');
      }
    } catch (err) {
      msg.textContent = '保存失败：' + (err && err.message ? err.message : String(err));
      msg.classList.add('error');
    } finally { saveBtn.disabled = false; }
  });
}

async function initAgent() {
  $('agentSendBtn').addEventListener('click', agentSend);
  $('agentStopBtn').addEventListener('click', async () => {
    if (!agent.runId) return;
    setAgentNotice('正在停止…');
    try { await api.aiStop(agent.runId); } catch { /* ignore */ }
  });
  $('agentNewBtn').addEventListener('click', agentNewConversation);
  $('agentDeleteBtn').addEventListener('click', agentDeleteConversation);
  $('agentSettingsBtn').addEventListener('click', openAgentSettings);
  if ($('agentOnboardBtn')) $('agentOnboardBtn').addEventListener('click', openAgentSettings);
  $('agentConvSelect').addEventListener('change', async (e) => {
    if (agent.streaming) { setAgentNotice('正在生成中，请先停止生成', true); e.target.value = agent.conv ? agent.conv.id : ''; return; }
    setAgentNotice('');
    await agentReloadConversation(e.target.value);
  });
  $('agentInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); agentSend(); }
  });
  $('agentMessages').addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[data-href]') : null;
    if (a) {
      e.preventDefault();
      const href = a.getAttribute('data-href') || '';
      if (/^https?:\/\//i.test(href) && typeof api.openExternal === 'function') api.openExternal(href);
    }
  });
  api.onAiEvent(handleAiEvent);
  if (api.onOpenAgentSettings) api.onOpenAgentSettings(() => { openAgentSettings(); });
  await loadAgentSettings();
  if (agent.settings && !agent.settings.hasKey && !/^http:\/\/(127\.0\.0\.1|localhost)/i.test(agent.settings.baseUrl || '')) {
    setAgentNotice('还没有配置模型：点击右上角「模型设置」填写 API 地址、Key 和模型');
  }
  const list = await api.aiChatsList();
  if (list && list.ok) {
    agent.chats = list.chats || [];
    let target = agent.chats[0] ? agent.chats[0].id : '';
    if (!target) {
      const c = await api.aiChatCreate();
      target = c && c.conversation ? c.conversation.id : '';
    }
    await refreshAgentChats(target);
    await agentReloadConversation(target);
  }
  renderAgentModelLabel();
  updateAgentButtons();
}


/* ---- 点单 ---- */

async function addToOrder(it) {
  const hash = it.hash || it.infoHash || '';
  if (!hash) return;
  const r = await api.orderAdd([{ hash, title: it.title || '', size: it.size || 0, publisher: it.publisher || '', source: it.source || '' }]);
  if (r && r.ok) {
    refreshOrder();
    if (overlay.type === 'search') overlayNotice(`已加入点单：${it.title || hash}`);
    if ($('tab-search').classList.contains('hidden') === false) setMsg('searchMsg', `已加入点单：${it.title || hash}`);
  } else {
    if (overlay.type === 'search') overlayNotice((r && r.reason) || '加入点单失败', true);
    setMsg('searchMsg', (r && r.reason) || '加入点单失败', true);
  }
}

async function refreshOrder() {
  try {
    const r = await api.orderGet();
    if (!r || !r.ok) return;
    const items = r.items || [];
    setSubCount('orderCountBadge', items.length, true);
    const box = $('orderList');
    box.textContent = '';
    $('orderConfirmBtn').disabled = items.length === 0;
    if (items.length === 0) { box.appendChild(el('p', 'hint', '点单是空的。去「搜索」里找资源，点「加入点单」。')); return; }
    const wrap = el('div', 'pair-list');
    for (const it of items) {
      const row = el('div', 'pair');
      row.style.cursor = 'default';
      const main = el('div', 'pair-main');
      main.appendChild(el('div', 'pair-title', it.title || '(无标题)'));
      const meta = [];
      if (it.publisher) meta.push(it.publisher);
      if (it.size) meta.push(fmtBytes(it.size));
      if (it.hash) meta.push(it.hash);
      main.appendChild(el('div', 'pair-meta', meta.join(' · ')));
      row.appendChild(main);
      const b = el('button', 'btn ghost', '移除');
      b.type = 'button';
      b.addEventListener('click', async () => { await api.orderRemove(it.hash); refreshOrder(); });
      row.appendChild(b);
      wrap.appendChild(row);
    }
    box.appendChild(wrap);
  } catch { /* ignore */ }
}

async function doOrderConfirm() {
  setMsg('orderMsg', '提交中…');
  $('orderLog').textContent = '';
  try {
    const r = await api.orderConfirm();
    const log = $('orderLog');
    if (!r || !Array.isArray(r.results)) { setMsg('orderMsg', (r && r.reason) || '提交失败', true); return; }
    for (const res of r.results) {
      const row = el('div', 'logrow ' + (res.added ? 'ok' : 'fail'));
      row.appendChild(el('span', 'logicon', res.added ? '✓' : '✗'));
      row.appendChild(el('span', 'logn', String(res.hash || '').slice(0, 12) + '…'));
      row.appendChild(el('span', 'logdetail', res.message || ''));
      log.appendChild(row);
    }
    setMsg('orderMsg', r.ok ? `已提交 ${r.added} / ${r.total} 个到下载器` : (r.reason || '提交失败'), !r.ok);
    refreshOrder();
    refreshDownloadTasks();
    if (r.ok && String((state.config || {}).downloader || '').toLowerCase() === 'builtin') switchOrderSub('download');
  } catch (err) {
    setMsg('orderMsg', '提交失败：' + (err && err.message ? err.message : err), true);
  }
}

/* ---- 内置 aria2c 下载任务（合并进「点单下载」页） ---- */

function fmtSpeed(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 B/s';
  return fmtBytes(v) + '/s';
}

function dlBadgeCls(t) {
  if (t.rawStatus === 'complete') return 'ok';
  if (t.rawStatus === 'error') return t.errorCode === '13' ? 'warn' : 'bad';
  if (t.rawStatus === 'paused') return 'warn';
  return 'active';
}

function renderDownloadTaskRow(t) {
  const row = el('div', 'dl-task');
  const head = el('div', 'dl-task-head');
  const name = el('div', 'dl-task-name', t.name || '获取元数据中…');
  name.title = t.name || '';
  head.appendChild(name);
  head.appendChild(el('span', 'dl-badge ' + dlBadgeCls(t), t.statusLabel || t.rawStatus || ''));
  row.appendChild(head);

  const bar = el('div', 'dl-bar');
  const fill = el('div', 'dl-bar-fill');
  fill.style.width = Math.max(0, Math.min(100, Number(t.progress) || 0)) + '%';
  if (t.rawStatus === 'complete') fill.classList.add('complete');
  if (t.rawStatus === 'error') fill.classList.add(t.errorCode === '13' ? 'warn' : 'error');
  bar.appendChild(fill);
  row.appendChild(bar);

  const meta = [];
  if (Number(t.totalLength) > 0) meta.push(`${fmtBytes(t.completedLength)} / ${fmtBytes(t.totalLength)}（${t.progress}%）`);
  else if (Number(t.completedLength) > 0) meta.push(`已下载 ${fmtBytes(t.completedLength)}`);
  if (t.rawStatus === 'active') {
    meta.push(fmtSpeed(t.downloadSpeed));
    meta.push(`连接 ${t.connections || 0} · 做种 ${t.numSeeders || 0}`);
  } else if (t.rawStatus === 'complete') {
    meta.push('已完成（不自动做种）');
  } else if (t.rawStatus === 'error') {
    meta.push(t.errorMessage || ('aria2 下载出错' + (t.errorCode ? '（错误码 ' + t.errorCode + '）' : '')));
  } else if (t.rawStatus === 'paused') {
    meta.push('已暂停');
  } else if (t.rawStatus === 'waiting') {
    meta.push('排队等待');
  }
  row.appendChild(el('div', 'dl-task-meta', meta.join(' · ')));
  const dirEl = el('div', 'pair-meta dl-task-dir', t.dir || '');
  dirEl.title = t.dir || '';
  row.appendChild(dirEl);

  const acts = el('div', 'dl-task-actions');
  const mkBtn = (label, cls, fn) => {
    const b = el('button', 'btn small ' + (cls || ''), label);
    b.type = 'button';
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const r = await fn();
        if (r && r.ok === false) setMsg('dlTaskMsg', r.reason || r.message || '操作失败', true);
        else { setMsg('dlTaskMsg', ''); await refreshDownloadTasks(); }
      } catch (err) {
        setMsg('dlTaskMsg', err && err.message ? err.message : String(err), true);
      } finally { b.disabled = false; }
    });
    return b;
  };
  if (t.rawStatus === 'active' || t.rawStatus === 'waiting') acts.appendChild(mkBtn('暂停', '', () => api.downloaderPause(t.gid)));
  if (t.rawStatus === 'paused') acts.appendChild(mkBtn('继续', '', () => api.downloaderResume(t.gid)));
  acts.appendChild(mkBtn('打开目录', '', () => api.downloaderOpenFolder(t.gid)));
  acts.appendChild(mkBtn('移除', 'ghost', () => api.downloaderRemove(t.gid)));
  row.appendChild(acts);
  return row;
}

function renderDownloadTasks(r) {
  const chip = $('dlEngineChip');
  const sum = $('dlTaskSummary');
  const list = $('dlTaskList');
  if (!chip || !list) return;
  list.textContent = '';
  if (!r || !r.ok) {
    setSubCount('dlCountBadge', 0, true);
    chip.textContent = 'aria2c 不可用';
    chip.className = 'chip bad';
    sum.textContent = '';
    setMsg('dlTaskMsg', (r && r.reason) || '获取下载任务失败', true);
    return;
  }
  setMsg('dlTaskMsg', '');
  if (!r.builtin) {
    setSubCount('dlCountBadge', 0, true);
    chip.textContent = '外部下载器：' + (r.type === 'qbittorrent' ? 'qBittorrent' : (r.type === 'bitcomet' ? 'BitComet' : (r.type || '—')));
    chip.className = 'chip';
    sum.textContent = '';
    list.appendChild(el('p', 'hint', '当前下载器不是内置 aria2c。到「设置 → 下载器」选择「内置（aria2c）」并保存后，任务会显示在这里；选择 BitComet / qBittorrent 时任务请在对应下载器里查看。'));
    return;
  }
  const info = r.info || {};
  chip.textContent = info.ok ? `aria2c ${info.version || ''} ✓`.trim() : `aria2c ✗ ${info.reason || '未就绪'}`;
  chip.className = 'chip ' + (info.ok ? 'ok' : 'bad');
  chip.title = info.ok ? (r.engine && r.engine.running ? '内置 aria2c 运行中' : '') : (info.reason || '');
  const tasks = r.tasks || [];
  const pending = tasks.filter((t) => t.rawStatus === 'active' || t.rawStatus === 'waiting' || t.rawStatus === 'paused').length;
  setSubCount('dlCountBadge', pending, true);
  sum.textContent = tasks.length ? `共 ${tasks.length} 个任务 · 进行中/等待 ${pending}` : '';
  if (!tasks.length) {
    list.appendChild(el('p', 'hint', '还没有下载任务。在点单里点「确认下载」或直接下载后，任务会出现在这里。'));
    return;
  }
  for (const t of tasks) list.appendChild(renderDownloadTaskRow(t));
}

let orderSubTab = 'order';

function setSubCount(id, n, hideZero) {
  const node = $(id);
  if (!node) return;
  const v = Number(n) || 0;
  node.textContent = v > 99 ? '99+' : String(v);
  node.classList.toggle('hidden', Boolean(hideZero) && v <= 0);
}

function switchOrderSub(sub, opts = {}) {
  const target = sub === 'download' ? 'download' : 'order';
  orderSubTab = target;
  const orderPane = $('orderSubOrder');
  const dlPane = $('orderSubDownload');
  if (orderPane) orderPane.classList.toggle('hidden', target !== 'order');
  if (dlPane) dlPane.classList.toggle('hidden', target !== 'download');
  document.querySelectorAll('#orderSubtabs .subtab').forEach((btn) => btn.classList.toggle('active', btn.dataset.sub === target));
  const meta = $('orderSubMeta');
  if (meta) meta.textContent = target === 'download' ? '内置 aria2c 下载进度' : '核对要提交下载的资源';
  if (opts.noRefresh) return;
  if (target === 'download') refreshDownloadTasks();
  else refreshOrder();
}
let dlTasksBusy = false;
async function refreshDownloadTasks() {
  if (dlTasksBusy) return;
  dlTasksBusy = true;
  try {
    const r = await api.downloaderTasks();
    renderDownloadTasks(r);
  } catch (err) {
    renderDownloadTasks({ ok: false, builtin: true, reason: err && err.message ? err.message : String(err) });
  } finally {
    dlTasksBusy = false;
  }
}

$('dlTaskRefreshBtn').addEventListener('click', () => refreshDownloadTasks());
setInterval(() => {
  if (document.hidden) return;
  const pane = $('tab-order');
  const subPane = $('orderSubDownload');
  if (pane && !pane.classList.contains('hidden') && subPane && !subPane.classList.contains('hidden')) refreshDownloadTasks();
}, 1500);


/* ---- 媒体库 ---- */

function savedLibraries() {
  const raw = state.config && state.config.libraries;
  return Array.isArray(raw) ? raw.map((s) => String(s || '')).filter(Boolean) : [];
}

function renderLibSelect(prefer) {
  const sel = $('libSelect');
  const libs = savedLibraries();
  const prev = prefer !== undefined ? prefer : sel.value;
  sel.textContent = '';
  if (libs.length === 0) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = '（还没有保存的媒体库）';
    sel.appendChild(o);
    return;
  }
  for (const p of libs) {
    const o = document.createElement('option');
    o.value = p;
    o.textContent = p;
    sel.appendChild(o);
  }
  if (prev && libs.includes(prev)) sel.value = prev;
}

async function saveLibraries(next, msg) {
  try {
    const r = await api.setConfigMany({ libraries: next });
    if (r && r.ok) {
      state.config = r.config || { ...state.config, libraries: next };
      renderLibSelect();
      setMsg('libMsg', msg);
    } else setMsg('libMsg', (r && r.reason) || '保存失败', true);
  } catch (err) {
    setMsg('libMsg', '保存失败：' + (err && err.message ? err.message : err), true);
  }
}

$('libAddBtn').addEventListener('click', async () => {
  const p = $('libPath').value.trim();
  if (!p) { setMsg('libMsg', '先选择 / 填一个媒体库目录', true); return; }
  const libs = savedLibraries();
  if (libs.some((x) => x.toLowerCase() === p.toLowerCase())) {
    renderLibSelect(p);
    setMsg('libMsg', '这个目录已经在媒体库列表里了');
    return;
  }
  await saveLibraries([...libs, p], '已添加媒体库：' + p);
  renderLibSelect(p);
});

$('libRemoveBtn').addEventListener('click', async () => {
  const sel = $('libSelect').value;
  if (!sel) { setMsg('libMsg', '没有选中的媒体库', true); return; }
  await saveLibraries(savedLibraries().filter((p) => p !== sel), '已移除媒体库：' + sel);
});

async function doMedia(action, apply) {
  const selected = $('libSelect') ? $('libSelect').value : '';
  const library = selected || $('libPath').value.trim();
  if (!library) { setMsg('libMsg', '先添加或选择一个媒体库目录', true); return; }
  setMsg('libMsg', action === 'deploy' ? '部署中…' : (apply ? '整理中…' : '演练中…'));
  try {
    const r = await api.mediaOp({ action, library, apply });
    if (r && r.ok !== false) {
      setMsg('libMsg', action === 'deploy' ? '部署完成' : (apply ? '整理完成' : '演练完成'));
      const pre = $('libLog');
      pre.classList.remove('hidden');
      pre.textContent = JSON.stringify(r, null, 2);
      if (action === 'deploy') {
        // 部署会改 savePath，重新取一次配置，让设置页 / 中转站输入框同步
        try {
          const c = await api.getConfig();
          if (c && c.ok) {
            state.config = c.config || state.config;
            fillSettings(state.config);
            $('stagingPath').value = state.config.savePath || '';
          }
        } catch { /* ignore */ }
      }
    } else setMsg('libMsg', (r && r.reason) || '操作失败', true);
  } catch (err) {
    setMsg('libMsg', '操作失败：' + (err && err.message ? err.message : err), true);
  }
}

/* ---- 设置 ---- */

/* ---- 外观：颜色主题 / 背景图片（0.4.4，桌面端独立保存） ---- */

const UI_THEMES = [
  { id: 'default', name: '默认深色', accent: '#f0a53a', dot: 'linear-gradient(135deg,#f0a53a,#0f1115)' },
  { id: 'midnight', name: '午夜蓝', accent: '#6aa9ff', dot: 'linear-gradient(135deg,#6aa9ff,#0a1220)' },
  { id: 'sakura', name: '樱粉', accent: '#ef91ae', dot: 'linear-gradient(135deg,#ffb3c8,#1a1217)' },
  { id: 'mint', name: '薄荷', accent: '#4fc3a1', dot: 'linear-gradient(135deg,#7ee0c0,#0d1715)' },
  { id: 'paper', name: '羊皮纸', accent: '#b8732a', dot: 'linear-gradient(135deg,#b8732a,#efe4cf)' },
];
let uiPrefs = null;

function hexLuminance(hex) {
  const h = String(hex || '').replace('#', '');
  if (h.length !== 6) return 0.5;
  const n = parseInt(h, 16);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
function lightenHex(hex, ratio = 0.22) {
  const h = String(hex || '').replace('#', '');
  if (h.length !== 6) return hex;
  const n = parseInt(h, 16);
  const mix = (c) => Math.round(c + (255 - c) * ratio);
  return '#' + [mix((n >> 16) & 255), mix((n >> 8) & 255), mix(n & 255)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function applyUiPrefs(prefs) {
  const p = prefs || {};
  const theme = UI_THEMES.find((t) => t.id === p.theme) || UI_THEMES[0];
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  const accent = /^#[0-9a-fA-F]{6}$/.test(String(p.accent || '')) ? String(p.accent) : '';
  const effectiveAccent = accent || theme.accent;
  if (accent) {
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-2', lightenHex(accent, 0.22));
    root.style.setProperty('--on-accent', hexLuminance(accent) > 0.55 ? '#101820' : '#ffffff');
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-2');
    root.style.removeProperty('--on-accent');
  }
  const hasBg = Boolean(p.backgroundUrl);
  if (hasBg) {
    root.style.setProperty('--bg-image', `url("${String(p.backgroundUrl).replace(/"/g, '%22')}")`);
    root.style.setProperty('--bg-size', p.bgFit === 'contain' ? 'contain' : (p.bgFit === 'tile' ? 'auto' : 'cover'));
    root.style.setProperty('--bg-repeat', p.bgFit === 'tile' ? 'repeat' : 'no-repeat');
    root.style.setProperty('--bg-blur', (Number(p.bgBlur) || 0) + 'px');
    root.style.setProperty('--bg-dim', String((Number(p.bgDim) || 0) / 100));
  } else {
    root.style.setProperty('--bg-image', 'none');
    root.style.setProperty('--bg-blur', '0px');
    root.style.setProperty('--bg-dim', '0');
  }
  root.style.setProperty('--card-opacity', String(Math.max(0.4, Math.min(1, (Number(p.cardOpacity) || 100) / 100))));
  // 悬浮窗气泡同步主题色
  try { api.floatApplyTheme?.({ accent: effectiveAccent, dark: theme.id !== 'paper' }); } catch { /* ignore */ }
  const accentInput = $('uiAccent');
  if (accentInput) accentInput.value = accent || theme.accent;
  const hint = $('uiAccentHint');
  if (hint) hint.textContent = accent ? '已自定义主色' : '跟随主题默认';
  const bgName = $('uiBgName');
  if (bgName) bgName.textContent = hasBg ? (p.background || '已设置背景') : '未设置';
  if ($('uiBgFit')) $('uiBgFit').value = p.bgFit || 'cover';
  if ($('uiBgBlur')) $('uiBgBlur').value = Number(p.bgBlur) || 0;
  if ($('uiBgDim')) $('uiBgDim').value = Number(p.bgDim) || 0;
  if ($('uiCardOpacity')) $('uiCardOpacity').value = Number(p.cardOpacity) || 100;
  document.querySelectorAll('#uiThemeList .theme-swatch').forEach((b) => b.classList.toggle('active', b.dataset.theme === theme.id));
  const clearBtn = $('uiClearBgBtn');
  if (clearBtn) clearBtn.disabled = !hasBg;
}

function renderThemeSwatches() {
  const box = $('uiThemeList');
  if (!box) return;
  box.textContent = '';
  for (const t of UI_THEMES) {
    const b = el('button', 'theme-swatch');
    b.type = 'button';
    b.dataset.theme = t.id;
    const dot = el('span', 'theme-dot');
    dot.style.background = t.dot;
    b.appendChild(dot);
    b.appendChild(document.createTextNode(t.name));
    b.addEventListener('click', () => { saveUiPrefs({ theme: t.id }); });
    box.appendChild(b);
  }
}

async function loadUiPrefs() {
  if (!api.uiGetPrefs) return;
  try {
    const r = await api.uiGetPrefs();
    if (r && r.ok) { uiPrefs = r.prefs; applyUiPrefs(uiPrefs); }
  } catch { /* ignore */ }
}

async function saveUiPrefs(patch) {
  if (!api.uiSetPrefs) return;
  try {
    const r = await api.uiSetPrefs(patch);
    if (r && r.ok) { uiPrefs = r.prefs; applyUiPrefs(uiPrefs); setMsg('uiPrefsMsg', '已应用'); }
    else setMsg('uiPrefsMsg', (r && r.reason) || '保存失败', true);
  } catch (err) { setMsg('uiPrefsMsg', '保存失败：' + (err && err.message ? err.message : err), true); }
}

function previewUiPrefs(patch) {
  if (!uiPrefs) return;
  uiPrefs = { ...uiPrefs, ...patch };
  applyUiPrefs(uiPrefs);
}

renderThemeSwatches();
if ($('uiAccent')) {
  $('uiAccent').addEventListener('input', () => { previewUiPrefs({ accent: $('uiAccent').value }); });
  $('uiAccent').addEventListener('change', () => { saveUiPrefs({ accent: $('uiAccent').value }); });
}
if ($('uiAccentReset')) $('uiAccentReset').addEventListener('click', () => { saveUiPrefs({ accent: '' }); });
if ($('uiPickBgBtn')) {
  $('uiPickBgBtn').addEventListener('click', async () => {
    try {
      const r = await api.uiPickBackground?.();
      if (r && r.ok) {
        if (!r.canceled) { uiPrefs = r.prefs; applyUiPrefs(uiPrefs); setMsg('uiPrefsMsg', '背景已更新'); }
      } else setMsg('uiPrefsMsg', (r && r.reason) || '选择背景失败', true);
    } catch (err) { setMsg('uiPrefsMsg', '选择背景失败：' + (err && err.message ? err.message : err), true); }
  });
}
if ($('uiClearBgBtn')) {
  $('uiClearBgBtn').addEventListener('click', async () => {
    try {
      const r = await api.uiClearBackground?.();
      if (r && r.ok) { uiPrefs = r.prefs; applyUiPrefs(uiPrefs); setMsg('uiPrefsMsg', '背景已清除'); }
      else setMsg('uiPrefsMsg', (r && r.reason) || '清除失败', true);
    } catch (err) { setMsg('uiPrefsMsg', '清除失败：' + (err && err.message ? err.message : err), true); }
  });
}
if ($('uiResetBtn')) {
  $('uiResetBtn').addEventListener('click', async () => {
    try {
      const r = await api.uiReset?.();
      if (r && r.ok) { uiPrefs = r.prefs; applyUiPrefs(uiPrefs); setMsg('uiPrefsMsg', '已恢复默认外观'); }
      else setMsg('uiPrefsMsg', (r && r.reason) || '恢复失败', true);
    } catch (err) { setMsg('uiPrefsMsg', '恢复失败：' + (err && err.message ? err.message : err), true); }
  });
}
if ($('uiBgFit')) $('uiBgFit').addEventListener('change', () => { saveUiPrefs({ bgFit: $('uiBgFit').value }); });
for (const [id, key] of [['uiBgBlur', 'bgBlur'], ['uiBgDim', 'bgDim'], ['uiCardOpacity', 'cardOpacity']]) {
  const node = $(id);
  if (!node) continue;
  node.addEventListener('input', () => { previewUiPrefs({ [key]: Number(node.value) }); });
  node.addEventListener('change', () => { saveUiPrefs({ [key]: Number(node.value) }); });
}

const CFG_IDS = {
  downloader: 'cfgDownloader', savePath: 'cfgSavePath', checkIntervalMinutes: 'cfgCheckInterval', namePreference: 'cfgNamePreference',
  bitcometBase: 'cfgBitcometBase', bitcometUser: 'cfgBitcometUser', bitcometPassword: 'cfgBitcometPassword',
  qbittorrentBase: 'cfgQbittorrentBase', qbittorrentUser: 'cfgQbittorrentUser', qbittorrentPassword: 'cfgQbittorrentPassword',
  proxy: 'cfgProxy', mikanBase: 'cfgMikanBase', bgmBase: 'cfgBgmBase', nyaaBase: 'cfgNyaaBase',
  animesgardenBase: 'cfgAnimesgardenBase', bangumimoeBase: 'cfgBangumimoeBase', dmhyBase: 'cfgDmhyBase',
  acgripBase: 'cfgAcgripBase', anibtBase: 'cfgAnibtBase', mkvMergePath: 'cfgMkvMergePath', ffmpegPath: 'cfgFfmpegPath',
};

function fillSettings(cfg) {
  const c = cfg || {};
  for (const [key, id] of Object.entries(CFG_IDS)) {
    const node = $(id);
    if (node) node.value = c[key] === undefined || c[key] === null ? '' : String(c[key]);
  }
}

async function saveSettings() {
  const patch = {};
  for (const [key, id] of Object.entries(CFG_IDS)) {
    const node = $(id);
    if (!node) continue;
    let v = node.value;
    if (key === 'checkIntervalMinutes') v = Number(v) || 30;
    patch[key] = v;
  }
  setMsg('cfgMsg', '保存中…');
  try {
    const r = await api.setConfigMany(patch);
    if (r && r.ok) {
      state.config = r.config;
      fillSettings(state.config);
      updateAutoCheckInfo();
      $('stagingPath').value = state.config.savePath || '';
      $('biliPath').value = state.config.biliCachePath || '';
      setMsg('cfgMsg', '已保存');
      // 代理可能变了：立刻强制重探一次连接状态，切回追番/搜索/点单时就不会还显示旧的「直连」
      refreshStatus(true);
    } else setMsg('cfgMsg', (r && r.reason) || '保存失败', true);
  } catch (err) {
    setMsg('cfgMsg', '保存失败：' + (err && err.message ? err.message : err), true);
  }
}

$('openSeasonBtn').addEventListener('click', () => { const cs = currentSeasonInfo(); openSeasonBrowse(cs.year, cs.season); });
$('openSeasonPickerBtn').addEventListener('click', openSeasonPicker);
$('subRefreshBtn').addEventListener('click', refreshSubs);
$('updCheckBtn').addEventListener('click', doCheckUpdates);
$('searchSource').addEventListener('change', renderSearchFilters);
$('searchBtn').addEventListener('click', doSearch);
$('searchKeyword').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
$('orderRefreshBtn').addEventListener('click', refreshOrder);
document.querySelectorAll('#orderSubtabs .subtab').forEach((btn) => btn.addEventListener('click', () => switchOrderSub(btn.dataset.sub)));
$('orderConfirmBtn').addEventListener('click', doOrderConfirm);
$('orderClearBtn').addEventListener('click', async () => { await api.orderClear(); refreshOrder(); });
$('libPickBtn').addEventListener('click', async () => { const r = await api.pickFolder({ title: '选择媒体库目录', defaultPath: $('libPath').value || undefined }); if (r && r.ok && r.path) $('libPath').value = r.path; });
$('libDeployBtn').addEventListener('click', () => doMedia('deploy', false));
$('libOrgDryBtn').addEventListener('click', () => doMedia('organize', false));
$('libOrgApplyBtn').addEventListener('click', () => doMedia('organize', true));
$('cfgSaveBtn').addEventListener('click', saveSettings);
$('cfgExportBtn').addEventListener('click', async () => {
  setMsg('cfgBackupMsg', '导出中…');
  try {
    const r = await api.exportConfigFile();
    if (r && r.ok) setMsg('cfgBackupMsg', `已导出：${r.subscriptions} 个订阅、${r.mirrors} 项镜像 → ${r.path}`);
    else if (r && !r.canceled) setMsg('cfgBackupMsg', r.reason || '导出失败', true);
    else setMsg('cfgBackupMsg', '');
  } catch (err) { setMsg('cfgBackupMsg', '导出失败：' + (err && err.message ? err.message : String(err)), true); }
});
$('cfgImportBtn').addEventListener('click', async () => {
  if (!window.confirm('导入配置会合并订阅（同一字幕组水位取较大值，不删除已有订阅），并按文件覆盖镜像信息（空 = 自动 / 直连）。继续？')) return;
  setMsg('cfgBackupMsg', '请选择配置文件…');
  try {
    const r = await api.importConfigFile();
    if (r && r.ok) {
      const s = r.subscriptions || {};
      const m = r.mirrors || {};
      setMsg('cfgBackupMsg', `导入完成：订阅新增 ${s.added || 0}、合并 ${s.merged || 0}、字幕组新增 ${s.addedGroups || 0}、镜像应用 ${m.applied || 0} 项；当前共 ${r.totalSubscriptions || 0} 个订阅`);
      // 刷新设置 / 订阅 / 更新 / 点单与源状态
      try {
        const cfg = await api.getConfig();
        if (cfg && cfg.ok) {
          state.config = cfg.config || {};
          fillSettings(state.config);
          $('stagingPath').value = state.config.savePath || '';
          $('biliPath').value = state.config.biliCachePath || '';
          updateAutoCheckInfo();
        }
      } catch { /* ignore */ }
      refreshSubs(); refreshUpdates(); refreshOrder(); refreshStatus(true);
    } else if (r && !r.canceled) setMsg('cfgBackupMsg', r.reason || '导入失败', true);
    else setMsg('cfgBackupMsg', '');
  } catch (err) { setMsg('cfgBackupMsg', '导入失败：' + (err && err.message ? err.message : String(err)), true); }
});
$('cfgDownloaderTestBtn').addEventListener('click', async () => {
  setMsg('cfgDownloaderMsg', '检测中…');
  try {
    const r = await api.downloaderInfo();
    if (r && r.ok) {
      const i = r.info || {};
      setMsg('cfgDownloaderMsg', i.ok ? `可用：${i.type || ''} ${i.version || ''}` : `不可用：${i.reason || ''}`, !i.ok);
    } else setMsg('cfgDownloaderMsg', (r && r.reason) || '检测失败', true);
  } catch (err) { setMsg('cfgDownloaderMsg', err && err.message ? err.message : String(err), true); }
});

/* ---- 悬浮窗开关（独立于配置保存，即时生效并持久化） ---- */

async function refreshFloatEnabled() {
  const cb = $('cfgFloatEnabled');
  if (!cb || !api.floatGetEnabled) return;
  try {
    const r = await api.floatGetEnabled();
    if (r && r.ok) cb.checked = Boolean(r.enabled);
  } catch { /* ignore */ }
}
if ($('cfgFloatEnabled')) {
  $('cfgFloatEnabled').addEventListener('change', async () => {
    const cb = $('cfgFloatEnabled');
    const want = cb.checked;
    try {
      const r = await api.floatSetEnabled(want);
      if (r && r.ok) {
        cb.checked = Boolean(r.enabled);
        setMsg('cfgFloatMsg', r.enabled ? '已显示悬浮窗' : '已隐藏悬浮窗，可在设置里重新打开');
      } else {
        cb.checked = !want;
        setMsg('cfgFloatMsg', (r && r.reason) || '切换失败', true);
      }
    } catch (err) {
      cb.checked = !want;
      setMsg('cfgFloatMsg', '切换失败：' + (err && err.message ? err.message : err), true);
    }
  });
  if (api.onFloatEnabled) {
    api.onFloatEnabled((d) => {
      const cb = $('cfgFloatEnabled');
      const on = Boolean(d && d.enabled);
      if (cb) cb.checked = on;
      setMsg('cfgFloatMsg', on ? '已显示悬浮窗' : '已隐藏悬浮窗，可在设置里重新打开');
    });
  }
}


/* ---- 更新偏好（静默安装）/ 更新缓存（0.4.4） ---- */

async function refreshUpdatePrefs() {
  if (!api.appUpdatePrefsGet) return;
  try { const r = await api.appUpdatePrefsGet(); if (r && r.ok) { const cb = $('cfgUpdateSilent'); if (cb) cb.checked = Boolean(r.silentInstall); } } catch { /* ignore */ }
}
if ($('cfgUpdateSilent')) {
  $('cfgUpdateSilent').addEventListener('change', async () => {
    const cb = $('cfgUpdateSilent'); const want = cb.checked;
    try {
      const r = await api.appUpdatePrefsSet({ silentInstall: want });
      if (r && r.ok) { cb.checked = Boolean(r.silentInstall); setMsg('cfgUpdatePrefsMsg', r.silentInstall ? '已开启静默安装（实验性）' : '已关闭静默安装，保留安装向导'); }
      else { cb.checked = !want; setMsg('cfgUpdatePrefsMsg', (r && r.reason) || '保存失败', true); }
    } catch (err) { cb.checked = !want; setMsg('cfgUpdatePrefsMsg', '保存失败：' + (err && err.message ? err.message : err), true); }
  });
}
async function refreshUpdateCacheInfo() {
  if (!api.appUpdateCacheInfo) return;
  try {
    const r = await api.appUpdateCacheInfo();
    if (r && r.ok) {
      const node = $('appUpdateCacheInfo'); const btn = $('appUpdateCacheClearBtn');
      if (node) node.textContent = `更新缓存：${(r.bytes || 0) > 0 ? fmtBytes(r.bytes) : '0 B'}${r.files ? '（' + r.files + ' 个文件）' : ''} · ${r.clearable ? '可清理' : '更新下载中 / 待安装，暂不可清理'}`;
      if (btn) btn.disabled = !r.clearable || !r.exists;
    }
  } catch { /* ignore */ }
}
if ($('appUpdateCacheClearBtn')) {
  $('appUpdateCacheClearBtn').addEventListener('click', async () => {
    const btn = $('appUpdateCacheClearBtn'); btn.disabled = true;
    try {
      const r = await api.appUpdateCacheClear();
      if (r && r.ok) setMsg('appUpdateCacheInfo', `已清理更新缓存，释放 ${(r.freedBytes || 0) > 0 ? fmtBytes(r.freedBytes) : '0 B'}`);
      else setMsg('appUpdateCacheInfo', (r && r.reason) || '清理失败', true);
    } catch (err) { setMsg('appUpdateCacheInfo', '清理失败：' + (err && err.message ? err.message : err), true); }
  });
}

/* ---- 自动检查提示 / 应用更新 / 媒体库运维 ---- */

function updateAutoCheckInfo() {
  const node = $('autoCheckInfo');
  if (!node) return;
  const m = Math.max(5, Number(state.config.checkIntervalMinutes) || 30);
  node.textContent = `每 ${m} 分钟自动检查 · 关闭窗口后驻留托盘`;
}

function showOpsResult(r) {
  const pre = $('opsLog');
  pre.classList.remove('hidden');
  pre.textContent = JSON.stringify(r, null, 2);
}

async function callOps(fn, args, msgId, busyText, okText) {
  setMsg(msgId, busyText);
  try {
    const r = await fn(args);
    if (r && r.ok !== false) { setMsg(msgId, okText); showOpsResult(r); }
    else setMsg(msgId, (r && r.reason) || '操作失败', true);
  } catch (err) {
    setMsg(msgId, '操作失败：' + (err && err.message ? err.message : err), true);
  }
}

$('catalogStatusBtn').addEventListener('click', () => callOps(api.mediaCatalog, { build: false }, 'catalogMsg', '查询中…', '季表索引状态'));
$('catalogBuildBtn').addEventListener('click', () => callOps(api.mediaCatalog, { build: true, years: 10 }, 'catalogMsg', '重建中…（可能要几分钟）', '季表索引重建完成'));
$('namesStatusBtn').addEventListener('click', () => callOps(api.mediaNames, { rebuild: false }, 'namesMsg', '查询中…', '名称库状态'));
$('namesRebuildBtn').addEventListener('click', () => callOps(api.mediaNames, { rebuild: true }, 'namesMsg', '下载并重建中…（可能要几分钟）', '名称库重建完成'));

$('alignBtn').addEventListener('click', async () => {
  setMsg('alignMsg', '扫描对齐中…');
  const box = $('alignSummary');
  box.textContent = '';
  try {
    const r = await api.mediaAlign({ root: $('alignRoot').value.trim(), maxDepth: Number($('alignDepth').value) || 6 });
    if (!r || !r.ok) { setMsg('alignMsg', (r && r.reason) || '对齐失败', true); return; }
    const confirmed = (r.matched || []).filter((m) => m.found && !m.needsConfirm).length;
    const suspected = (r.matched || []).filter((m) => m.needsConfirm).length;
    setMsg('alignMsg', `完成：扫描 ${r.scanned?.series ?? 0} 部 · 匹配 ${(r.matched || []).length} 条（确定 ${confirmed} / 疑似 ${suspected}）· 未订阅 ${(r.unsubscribed || []).length} 部`);
    for (const m of r.matched || []) {
      const row = el('div', 'pair');
      row.style.cursor = 'default';
      const main = el('div', 'pair-main');
      main.appendChild(el('div', 'pair-title', `${m.title || ''}${m.needsConfirm ? '（疑似：' + (m.suspectedTitle || m.localTitle || '') + '）' : ''}`));
      main.appendChild(el('div', 'pair-meta', `本地：${m.localTitle || ''}${m.matchedKey ? ' · 键：' + m.matchedKey : ''}${m.confidence !== undefined ? ' · 置信度：' + m.confidence : ''}`));
      row.appendChild(main);
      row.appendChild(el('span', 'badge', m.found ? (m.needsConfirm ? '疑似' : '已匹配') : '未找到'));
      box.appendChild(row);
    }
    showOpsResult(r);
  } catch (err) {
    setMsg('alignMsg', '对齐失败：' + (err && err.message ? err.message : err), true);
  }
});

/* ---- 应用更新（electron-updater，由主进程推送状态） ---- */

function renderAppUpdate(st) {
  if (!st) return;
  const msg = $('appUpdateMsg');
  const ib = $('appUpdateInstallBtn');
  if (st.state === 'checking') msg.textContent = '检查中…';
  else if (st.state === 'available') msg.textContent = `发现新版本 v${st.version || ''}，正在下载…`;
  else if (st.state === 'not-available') { msg.textContent = '已是最新版本'; ib.classList.add('hidden'); }
  else if (st.state === 'downloading') msg.textContent = `下载中… ${st.percent || 0}%`;
  else if (st.state === 'downloaded') { msg.textContent = `新版本 v${st.version || ''} 已下载，重启后安装`; ib.classList.remove('hidden'); }
  else if (st.state === 'error') { msg.textContent = '检查失败：' + (st.message || ''); ib.classList.add('hidden'); }
  refreshUpdateCacheInfo();
}

$('appUpdateBtn').addEventListener('click', async () => {
  setMsg('appUpdateMsg', '检查中…');
  $('appUpdateInstallBtn').classList.add('hidden');
  try {
    const r = await api.appUpdateCheck();
    if (r && r.ok) {
      if (r.state === 'not-available') setMsg('appUpdateMsg', '已是最新版本');
      else if (r.state === 'downloaded') renderAppUpdate({ state: 'downloaded', version: r.latest });
    } else setMsg('appUpdateMsg', '检查失败：' + ((r && r.reason) || '未知原因'), true);
  } catch (err) {
    setMsg('appUpdateMsg', '检查失败：' + (err && err.message ? err.message : err), true);
  }
});
if ($('appUpdatePreBtn')) {
  $('appUpdatePreBtn').addEventListener('click', async () => {
    const btn = $('appUpdatePreBtn');
    btn.disabled = true;
    setMsg('appUpdateMsg', '正在检查预发布版本…');
    try {
      const r = await api.appUpdateCheckPrerelease?.();
      if (!r || !r.ok) {
        if (r && r.busy) setMsg('appUpdateMsg', '正在检查更新，请稍候…');
        else setMsg('appUpdateMsg', (r && r.reason) || '获取预发布版本失败', true);
        return;
      }
      if (r.state === 'not-available') setMsg('appUpdateMsg', '暂无可用的预发布版本（已是最新）');
      else if (r.state === 'downloaded') renderAppUpdate({ state: 'downloaded', version: r.latest });
      else if (r.state === 'available' || r.state === 'downloading') setMsg('appUpdateMsg', `发现预发布版本 v${r.latest || ''}，正在下载…`);
      else setMsg('appUpdateMsg', `已检查最新预发布版本 v${r.latest || ''}`);
    } catch (err) {
      setMsg('appUpdateMsg', '获取预发布版本失败：' + (err && err.message ? err.message : err), true);
    } finally {
      btn.disabled = false;
    }
  });
}
$('appUpdateInstallBtn').addEventListener('click', async () => {
  setMsg('appUpdateMsg', '正在退出并安装更新…');
  try {
    const r = await api.appUpdateInstall();
    if (r && !r.ok) setMsg('appUpdateMsg', (r && r.reason) || '安装失败', true);
  } catch (err) {
    setMsg('appUpdateMsg', '安装失败：' + (err && err.message ? err.message : err), true);
  }
});
api.onAppUpdateStatus((st) => renderAppUpdate(st));
api.onUpdatesChanged((type, data) => {
  if (type === 'changed') { refreshSubs(); refreshUpdates(); }
  else if (type === 'error') { setMsg('subMsg', '后台检查失败：' + ((data && data.message) || ''), true); }
});

/* ---- 内置工具在线更新（FFmpeg / MKVToolNix） ---- */

function renderToolUpdateInfo(r) {
  const box = $('cfgToolUpdateInfo');
  box.textContent = '';
  if (!r || !r.tools) return;
  const wrap = el('div', 'pair-list');
  for (const key of ['mkvtoolnix', 'ffmpeg']) {
    const t = r.tools[key] || {};
    const name = key === 'ffmpeg' ? 'FFmpeg' : 'MKVToolNix';
    const row = el('div', 'pair');
    row.style.cursor = 'default';
    const main = el('div', 'pair-main');
    main.appendChild(el('div', 'pair-title', name));
    let text = '';
    if (!t.ok) text = '检查失败：' + (t.reason || '未知原因');
    else if (t.upToDate) text = `当前 ${t.current || '未知'} · 已是最新（${t.latest}）`;
    else text = `当前 ${t.current || '未知'} → 最新 ${t.latest} · 可更新`;
    main.appendChild(el('div', 'pair-meta', text));
    row.appendChild(main);
    row.appendChild(el('span', 'badge', t.ok ? (t.upToDate ? '已是最新' : '有更新') : '检查失败'));
    wrap.appendChild(row);
  }
  box.appendChild(wrap);
}

async function doToolUpdateCheck() {
  setMsg('cfgToolUpdateMsg', '检查中…');
  $('cfgUpdateToolsBtn').disabled = true;
  try {
    const r = await api.toolUpdatesCheck();
    if (!r || !r.ok) { setMsg('cfgToolUpdateMsg', '检查失败：' + ((r && r.reason) || '未知原因'), true); return; }
    renderToolUpdateInfo(r);
    const keys = ['ffmpeg', 'mkvtoolnix'];
    const avail = keys.filter((k) => r.tools[k] && r.tools[k].ok && !r.tools[k].upToDate);
    const failed = keys.filter((k) => r.tools[k] && !r.tools[k].ok);
    $('cfgUpdateToolsBtn').disabled = avail.length === 0;
    if (avail.length > 0) setMsg('cfgToolUpdateMsg', `有 ${avail.length} 个工具可更新`);
    else if (failed.length > 0) setMsg('cfgToolUpdateMsg', '部分工具检查失败，见下方说明', true);
    else setMsg('cfgToolUpdateMsg', '都是最新版本');
  } catch (err) {
    setMsg('cfgToolUpdateMsg', '检查失败：' + (err && err.message ? err.message : err), true);
  }
}

async function doToolUpdateRun() {
  $('cfgUpdateToolsBtn').disabled = true;
  $('cfgCheckToolsBtn').disabled = true;
  setMsg('cfgToolUpdateMsg', '开始检查并更新…');
  try {
    const r = await api.toolUpdatesRun();
    if (r && r.tools) {
      state.tools = r.tools;
      renderTools();
    }
    if (r && r.ok) setMsg('cfgToolUpdateMsg', '内置工具更新完成');
    else {
      const bad = ((r && r.results) || []).find((x) => !x.ok);
      setMsg('cfgToolUpdateMsg', '更新失败：' + ((bad && bad.reason) || (r && r.reason) || '未知原因'), true);
    }
    const rc = await api.toolUpdatesCheck();
    if (rc && rc.ok) {
      renderToolUpdateInfo(rc);
      const keys = ['ffmpeg', 'mkvtoolnix'];
      const avail = keys.filter((k) => rc.tools[k] && rc.tools[k].ok && !rc.tools[k].upToDate);
      $('cfgUpdateToolsBtn').disabled = avail.length === 0;
    }
  } catch (err) {
    setMsg('cfgToolUpdateMsg', '更新失败：' + (err && err.message ? err.message : err), true);
  } finally {
    $('cfgCheckToolsBtn').disabled = false;
  }
}

$('cfgCheckToolsBtn').addEventListener('click', doToolUpdateCheck);
$('cfgUpdateToolsBtn').addEventListener('click', doToolUpdateRun);
api.onToolUpdateProgress((p) => {
  if (!p) return;
  const name = p.tool === 'ffmpeg' ? 'FFmpeg' : 'MKVToolNix';
  if (p.phase === 'start') setMsg('cfgToolUpdateMsg', `开始更新 ${name}${p.latest ? ' ' + p.latest : ''}…`);
  else if (p.phase === 'download') setMsg('cfgToolUpdateMsg', `下载 ${name}${p.latest ? ' ' + p.latest : ''} 中… ${(Number(p.bytes || 0) / 1048576).toFixed(1)} MB`);
  else if (p.phase === 'verify') setMsg('cfgToolUpdateMsg', `校验 ${name} 下载包…`);
  else if (p.phase === 'extract') setMsg('cfgToolUpdateMsg', `解压 ${name}…`);
  else if (p.phase === 'install') setMsg('cfgToolUpdateMsg', `替换 ${name} 内置文件…`);
});

/* ================= 初始化 ================= */

(async function init() {
  try {
    const [info, cfg, tools] = await Promise.all([api.info(), api.getConfig(), api.toolsInfo()]);
    state.info = info || {};
    if (cfg && cfg.ok) {
      state.config = cfg.config || {};
      $('stagingPath').value = state.config.savePath || '';
      $('biliPath').value = state.config.biliCachePath || '';
      fillSettings(state.config);
    }
    if (tools && tools.ok) state.tools = tools;
    $('ver').textContent = state.info.version ? 'v' + state.info.version : '';
    $('appVer').textContent = state.info.version ? 'v' + state.info.version : '';
    renderTools();
    updateProcessBtn();
    updateCoverBtn();
    updateBiliBtn();
    updateAutoCheckInfo();
    refreshFloatEnabled();
    loadUiPrefs();
    refreshUpdatePrefs();
    refreshUpdateCacheInfo();
    renderLibSelect();
    refreshSubs();
    refreshUpdates();
    refreshOrder();
    initAgent().catch(() => {});
    api.sourcesList().then((r) => {
      if (r && r.ok) { sourceList = r.sources || []; renderSearchSourceOptions(); }
    }).catch(() => {});
    api.appUpdateState().then((r) => {
      if (r && r.ok && r.state && r.state.state && r.state.state !== 'idle') renderAppUpdate(r.state);
    }).catch(() => {});
    switchTab('follow');
  } catch (err) {
    setMsg('settingsMsg', '初始化失败：' + (err && err.message ? err.message : err), true);
  }
})();
