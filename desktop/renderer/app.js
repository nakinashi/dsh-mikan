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
  node.textContent = text || '';
  node.classList.toggle('error', Boolean(isError));
}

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

const TAB_TITLES = { follow: '追番', search: '搜索', order: '点单', library: '媒体库', mux: '字幕压制', cover: '封面压制', bili: 'B 站缓存', settings: '设置' };

function switchTab(tab) {
  const map = { follow: 'tab-follow', search: 'tab-search', order: 'tab-order', library: 'tab-library', mux: 'tab-mux', cover: 'tab-cover', bili: 'tab-bili', settings: 'tab-settings' };
  for (const [name, id] of Object.entries(map)) $(id).classList.toggle('hidden', name !== tab);
  document.querySelectorAll('#tabs .tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
  if ($('pageTitle')) $('pageTitle').textContent = TAB_TITLES[tab] || '';
  // 追番 / 搜索 / 点单：右上角显示 连接模式 + 下载器状态；下方状态条显示各源连接状态
  const netTab = tab === 'follow' || tab === 'search' || tab === 'order';
  $('netStatus').classList.toggle('hidden', !netTab);
  $('stMode').style.display = netTab ? '' : 'none';
  $('stDownloader').style.display = netTab ? '' : 'none';
  if (netTab) ensureStatus();
  // 压制相关（字幕 / 封面 / B 站缓存）：右上角显示两个内置工具的状态
  const toolTab = tab === 'mux' || tab === 'cover' || tab === 'bili';
  $('chipMkv').style.display = toolTab ? '' : 'none';
  $('chipFfmpeg').style.display = toolTab ? '' : 'none';
}
document.querySelectorAll('#tabs .tab').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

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
  const typeName = dl.type === 'qbittorrent' ? 'qBittorrent' : (dl.type === 'bitcomet' ? 'BitComet' : (dl.type || '下载器'));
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

function renderSearchSourceOptions() {
  const sel = $('searchSource');
  sel.textContent = '';
  for (const s of sourceList) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.label || s.id;
    sel.appendChild(o);
  }
  renderSearchFilters();
}

function renderSearchFilters() {
  const box = $('searchFilters');
  box.textContent = '';
  const src = sourceList.find((s) => s.id === $('searchSource').value);
  if (!src) return;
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
  const src = $('searchSource').value;
  const filters = {};
  document.querySelectorAll('#searchFilters .filter-control').forEach((node) => {
    const v = String(node.value || '').trim();
    if (v) filters[node.dataset.key] = v;
  });
  setMsg('searchMsg', '搜索中…');
  try {
    const r = await api.sourcesSearch({
      source: src,
      keyword: q,
      filters,
      limit: Number($('searchLimit').value) || 20,
      withHash: src === 'nyaa' && $('searchWithHash').checked,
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
  } catch (err) {
    setMsg('orderMsg', '提交失败：' + (err && err.message ? err.message : err), true);
  }
}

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
$('orderConfirmBtn').addEventListener('click', doOrderConfirm);
$('orderClearBtn').addEventListener('click', async () => { await api.orderClear(); refreshOrder(); });
$('libPickBtn').addEventListener('click', async () => { const r = await api.pickFolder({ title: '选择媒体库目录', defaultPath: $('libPath').value || undefined }); if (r && r.ok && r.path) $('libPath').value = r.path; });
$('libDeployBtn').addEventListener('click', () => doMedia('deploy', false));
$('libOrgDryBtn').addEventListener('click', () => doMedia('organize', false));
$('libOrgApplyBtn').addEventListener('click', () => doMedia('organize', true));
$('cfgSaveBtn').addEventListener('click', saveSettings);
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
    renderLibSelect();
    refreshSubs();
    refreshUpdates();
    refreshOrder();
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
