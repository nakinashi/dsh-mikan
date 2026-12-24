window.__ModuleLoader__.load({
  id: 'dsh-mikan',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const API = '/dsh-mikan';
    /** Per-source namespace for the Mikan module (`getJson` prepends API). */
    const MIKAN = '/source/mikan';
    const WEEK = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    /** nyaa categories, named in Chinese; only the Anime branch is relevant. */
    const NYAA_CATEGORIES = [
      ['1_0', '全部'],
      ['1_1', '音乐视频'],
      ['1_2', '英译'],
      ['1_3', '非英译（中字为主）'],
      ['1_4', '生肉'],
    ];
    /** Active Chinese fansub groups used to filter nyaa results locally. */
    const NYAA_GROUPS = [
      'ANi', 'LoliHouse', '喵萌奶茶屋', '桜都字幕组', '诸神字幕组',
      'SweetSub', '北宇治字幕组', 'Prejudice-Studio', '幻樱字幕组', '凉风字幕组',
    ];
    /** Fired after any action that can change the update digest. */
    const CHANGED_EVENT = 'dsh-mikan:changed';

    /** 统一筛选项的展示名（源按自己的能力声明 decides 显示哪些）。 */
    const FILTER_LABELS = {
      type: '类型', subtitle: '字幕', publisher: '发布者', fansub: '字幕组',
      category: '分类', provider: '子源', preset: '预设',
    };

    /**
     * 源是否可用：只看探测结果（/state 的 mikanOk / nyaa，/source-status 的新源），
     * 不按「代理/直连」批量判断——有镜像时直连也可能可用。
     */
    function sourceAvailable(s, state) {
      if (!s) return false;
      if (s.id === 'mikan') return state?.mikanOk !== false;
      if (s.id === 'nyaa') return Boolean(state?.nyaa);
      const statuses = Array.isArray(state?.sourceStatus) ? state.sourceStatus : [];
      const st = statuses.find((x) => x.id === s.id);
      return Boolean(st && st.ok);
    }

    /** 字节数 → 展示用（十进制，和 mikan / nyaa 的显示一致）。 */
    function fmtBytes(n) {
      const v = Number(n) || 0;
      if (v <= 0) return '';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let i = 0;
      let x = v;
      while (x >= 1000 && i < units.length - 1) { x /= 1000; i += 1; }
      // 注意：Math.round 返回的是 number，后面不能直接 .replace
      const text = x >= 100 ? String(Math.round(x)) : x.toFixed(1);
      return text.replace(/\.0$/, '') + ' ' + units[i];
    }

    async function getJson(path, init) {
      const res = await fetch(API + path, init);
      if (!res.ok) throw new Error('请求失败（HTTP ' + res.status + '）');
      return res.json();
    }

    async function postJson(path, body) {
      return getJson(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
    }

    /** 把视频按父目录分组，可选按文件名过滤。 */
    function groupVideosByDir(videos, filter) {
      const kw = String(filter || '').trim().toLowerCase();
      const groups = new Map();
      for (const v of videos) {
        if (kw && !v.toLowerCase().includes(kw)) continue;
        const dir = v.replace(/[\\/][^\\/]+$/, '');
        if (!groups.has(dir)) groups.set(dir, []);
        groups.get(dir).push(v);
      }
      return Array.from(groups.entries());
    }

    /** 目录相对中转站根的可读名。 */
    function dirLabel(dir, root) {
      if (!root) return dir;
      const rel = dir.startsWith(root) ? dir.slice(root.length).replace(/^[\\/]+/, '') : dir;
      return rel || '（中转站根目录）';
    }

    const border = '1px solid var(--dsw-alias-border, rgba(128,128,128,.25))';
    const panel = { border, borderRadius: 10, background: 'var(--dsw-alias-surface, transparent)' };
    const muted = { opacity: 0.62, fontSize: 12 };
    const row = { display: 'flex', gap: 10, alignItems: 'center', padding: '7px 0', borderBottom: border };
    const SUB_LABEL = { trad: '繁', simp: '简', multi: '多' };
    const SUB_COLOR = {
      trad: 'var(--dsw-alias-warning, #f08c00)',
      simp: 'var(--dsw-alias-success, #2f9e44)',
      multi: 'var(--dsw-alias-text-secondary, #868e96)',
    };

    function Pill({ ok, warn, children, onClick, title }) {
      const color = warn
        ? 'var(--dsw-alias-warning, #f08c00)'
        : (ok ? 'var(--dsw-alias-success, #2f9e44)' : 'var(--dsw-alias-danger, #e03131)');
      return h('span', {
        onClick,
        title,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12,
          padding: '2px 8px', borderRadius: 999, border,
          color,
          cursor: onClick ? 'pointer' : 'default',
        },
      }, h('span', { style: { width: 6, height: 6, borderRadius: '50%', background: 'currentColor' } }), children);
    }

    function MikanIcon({ size = 18 }) {
      const [level, setLevel] = useState('none');
      useEffect(() => {
        let stopped = false;
        const tick = async () => {
          try {
            const s = await getJson('/status');
            if (!stopped) setLevel(s.level || 'none');
          } catch { /* keep the previous dot */ }
        };
        tick();
        const timer = setInterval(tick, 30000);
        const onChange = () => { tick(); };
        const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
        window.addEventListener(CHANGED_EVENT, onChange);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
          stopped = true;
          clearInterval(timer);
          window.removeEventListener(CHANGED_EVENT, onChange);
          document.removeEventListener('visibilitychange', onVisible);
        };
      }, []);
      const dot = level === 'many' ? '#e03131' : level === 'few' ? '#f08c00' : '#2f9e44';
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true,
      },
        h('circle', { cx: 12, cy: 13, r: 7 }),
        h('path', { d: 'M12 6c1.6 2 3.6 2.8 5.6 2.6-1 2.4-3 3.8-5.6 4.2-2.6-.4-4.6-1.8-5.6-4.2 2 .2 4-.6 5.6-2.6z' }),
        h('circle', { cx: 19.5, cy: 4.5, r: 3.2, fill: dot, stroke: 'none' }));
    }

    function Overlay({ title, onClose, actions, children }) {      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 60, display: 'flex',
          alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.42)',
        },
        onClick: onClose,
      }, h('div', {
        onClick: (e) => e.stopPropagation(),
        style: {
          ...panel, width: 'min(820px, 94vw)', maxHeight: '80vh', display: 'flex',
          flexDirection: 'column', background: 'var(--dsw-alias-bg, #1a1a1a)',
          boxShadow: '0 18px 48px rgba(0,0,0,.42)',
        },
      },
        h('div', {
          style: { display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: border, flexWrap: 'wrap' },
        },
          h('div', { style: { flex: 1, fontSize: 14, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } }, title),
          actions || null,
          h('button', { onClick: onClose }, '关闭')),
        h('div', { style: { padding: '12px 16px', overflow: 'auto' } }, children),
      ));
    }

    /** Extract the port from a proxy string; the plugin only ever uses localhost. */
    /** User manual dialog: static content, so it only needs a close callback. */
    function ManualDialog({ onClose }) {
      const sections = [
        ['快速开始', [
          '在对话里说「部署媒体库」：可以指定一个专门目录（如 D:\\Anime），不指定则用当前会话的工作区。',
          'DSH 的默认工作区或配置目录不能当媒体库。',
          '部署会创建「下载中转站」，并把下载器的默认路径改到那里。',
          '这个文件夹不要删除或重命名，整理和压制功能都依赖它。',
          '要用压制器的话，另外装一下 MKVToolNix；没装也能正常追番。',
        ]],
        ['订阅番剧', [
          '点「当季浏览」或「往季浏览」，在弹窗里按 季度 → 番剧 → 字幕组 逐级浏览（顶部面包屑和「返回上一级」可回退）。',
          '在番剧的字幕组列表点「订阅」；订阅从该组最新一集开始，之后的新集会提示。',
          '「检查更新」可以手动查一次；后台默认每 30 分钟检查一次，与页面是否打开无关。',
          '订阅以周表（周一~周日）展示；点番名可看字幕组与作品。「静默」会把番从周表收起但继续收更新；静默列表的「管理」支持批量取消。',
        ]],
        ['点单下载', [
          '搜到资源后加入点单，在会话顶部的「番剧下载点单」里确认。',
          '确认后才会真正交给下载器，不会自动下载。',
        ]],
        ['搜索资源', [
          '选源并输入关键词，点「检索」：结果在弹窗里显示，可「显示更多 / 显示全部」，每条可「加入点单」。',
          '蜜柑用中文名搜。',
          'nyaa 中/日/英都可以直接输：中文会先自动转成罗马音再检索（nyaa 主要按罗马音索引），转不出来就用原文搜；结果带做种数。',
          '筛选项随源能力变化；中文名搜不到时先用名称转换查一下别名，错一个字也能认出来。',
        ]],
        ['MKV 压制器', [
          '压制器分两块：「字幕压制」和「封面压制」，互不影响。',
          '需要 MKVToolNix：状态条显示「MKVToolNix 不可用」时，点它看安装指引，装好后在设置里填 mkvmerge 路径即可。',
          '字幕压制：先把视频和字幕放进「下载中转站」，点「用户手册」右边的「压制器」→「扫描中转站」。',
          '视频与字幕按「文件名 → 番名+集数」两级自动配对；简繁双语都会嵌入，简体设为默认字幕。',
          '不重新编码，900MB 一集大约 5 秒；输出到「下载中转站\\压制后\\番名\\」，不覆盖原文件。',
          '压制后会检查原视频的轨道是否都在，丢了会在结果里提示；解析不出番名或集数的条目不会自动配对。',
          '封面压制：填封面图片路径 → 扫描视频 → 勾选 → 开始换封面。',
          '只换封面图片：原地改附件，不重新封装、不动字幕轨道，一个约 0.5 秒。',
          '列表按目录分组、可折叠，目录头能整组勾选；支持文件名过滤和全选。mkv 直接改附件，mp4 用 ffmpeg 重封装（需装 ffmpeg）。',
        ]],
        ['整理媒体库', [
          '下载完成后说「整理」，会按【YYYY.M】番名/Season N 归类。',
          '【YYYY.M】取第一季播出季度；没有分季的电影取上映年月。',
          '多季放 Season 2、Season 3；OVA、Movie、特典各自单独目录。',
          '默认只演练不移动，确认后才真正搬运。',
        ]],
        ['加载与刷新', [
          '首次进入或切回追番助手时会有 2~5 秒的加载等待，期间状态条和压制器尚未就绪。',
          '这是本插件的特色，不得不品——它挡的是手快的操作，等完就是完整状态（订阅、环境、压制器、更新摘要一起到位）。',
          '页面打开期间每 30 秒刷新一次显示；浏览器标签切走时暂停，切回时立即刷新。',
          '订阅更新由后台定时检查：默认每 30 分钟抓一次 RSS，设置里可改间隔，与页面是否打开无关。',
          '发现新集时侧栏圆点变黄（1~2 部）/ 变红（3 部以上），标记已读后恢复绿色。',
          '点「刷新」按钮会立即重新探测环境；点「检查更新」立即抓一次 RSS，不用等后台周期。',
        ]],
        ['桌面端 · 追番助手', [
          '同一套核心还有一个独立桌面端「追番助手」：左侧栏 9 个页面（追番 / 搜索 / Agent / 点单下载 / 媒体库 / 字幕压制 / 封面压制 / B 站缓存 / 设置）；自 0.4.2 起带 Agent（自备 API Key 的 AI 对话）。',
          '桌面端内置 ffmpeg、MKVToolNix 与 aria2c 1.37.0 内置下载器（「点单下载」页可切换「任务点单 / 下载」子页签）；「设置 → 工具路径」里可检查并在线更新 ffmpeg / MKVToolNix（aria2c 不参与在线更新）。',
          '桌面端的追番同样用 7 列周表 + 弹层浏览（面包屑逐级：季度 → 番剧 → 字幕组作品）；搜索与点单也用弹层显示结果；0.4.3-beta.1 修复了所有源搜索都报「未知源：[object Object]」的传参 bug。',
          '0.4.2 起有常驻悬浮窗（mikan 图标占位）：悬停展开漫画对话框，底栏「内置下载 / 消息 / 对话」；左键单击固定、双击打开主窗口、可拖动记忆；新消息自动弹出；右键菜单可「隐藏悬浮窗」，设置里可开关显示。多显示器 / 不同 DPI 下会自动调整气泡方向与尾巴。',
          '关闭窗口会隐藏到系统托盘，后台按间隔检查订阅；订阅更新、下载完成、应用更新会写入悬浮窗「消息」并发系统通知；「设置 → 应用更新」支持自动更新（仅安装版，beta 需手动安装）。',
          '内置 aria2c 退出前会保存 aria2.session 并优雅关闭，未完成任务下次启动恢复。桌面端的配置与订阅保存在 %APPDATA%\\dsh-mikan-desktop\\data，和本插件的配置、订阅互不共用；配置导出 / 导入两端格式互通（不含密码 / API Key / 下载目录）。',
        ]],
        ['设置', [
          '保存路径、检查间隔、番剧文件夹命名方式（中文/日文/英文）。',
          '连接：代理、Mikan、Bangumi、Nyaa、下载器。',
          '压制器：mkvmerge 路径（留空自动检测）。',
          '本地索引：季表与名称库，可查看状态或重建。',
        ]],
        ['本地索引', [
          '季表记录每部番的 Mikan id，名称库记录中/日/英文名、罗马音与首播日期。',
          '名称库离线可用，整理和压制时不用每次联网。',
          '重建名称库需要联网一次（约 7 MB）。',
        ]],
        ['找不到番？', [
          '换个名字试试，也可以先用名称转换查别名。',
          '中文名在 nyaa 搜不到时，通常是还没收录罗马音，用日文原名再试一次。',
        ]],
      ];
      return h(Overlay, {
        title: '追番助手 · 用户手册', onClose,
      }, h('div', { style: { lineHeight: 1.85, fontSize: 13 } },
        sections.map(([title, items]) => h('div', { key: title, style: { marginBottom: 18 } },
          h('div', { style: { fontWeight: 600, marginBottom: 6 } }, title),
          items.map((t, i) => h('div', { key: i, style: { ...muted, marginBottom: 4 } }, '· ' + t))))));
    }

    /** Season picker: only needs the pick callback and a close callback. */
    function SeasonPickerDialog({ onPick, onClose }) {
      return h(Overlay, {
        title: '往季浏览', onClose,
      }, h('div', null,
        h('div', { style: { ...muted, marginBottom: 10 } }, '选一个年份和季节'),
        Array.from({ length: 12 }, (_, i) => new Date().getFullYear() - i).map((y) => h('div', {
          key: y,
          style: { display: 'flex', gap: 8, alignItems: 'center', padding: '7px 0', borderBottom: border },
        },
          h('span', { style: { width: 52, fontWeight: 600, fontSize: 13 } }, String(y)),
          [['冬', '1月'], ['春', '4月'], ['夏', '7月'], ['秋', '10月']].map(([s, m]) => h('button', {
            key: s,
            style: { minWidth: 72 },
            onClick: () => onPick(y, s),
          }, `${s}（${m}）`)),
        ))));
    }

    /** Environment status pills; each opens its own configuration dialog. */
    function StatusPills({ state, onProxy, onMikan, onBgm, onNyaa, onSource, onDownloader, onMkv, onFfmpeg }) {
      if (!state) return null;
      const rowStyle = { display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' };
      // 第一行：网络状态 + 搜索源状态
      const netPills = [
        h(Pill, {
          key: 'proxy',
          ok: state.mode === 'proxy',
          warn: state.mode !== 'proxy',
          onClick: onProxy,
        }, state.mode === 'proxy' ? '代理模式' : '直连模式'),
        h(Pill, {
          key: 'mikan',
          ok: state.mikanOk !== false,
          onClick: onMikan,
        }, state.mikanOk !== false ? 'Mikan 可用' : 'Mikan 不可用'),
        h(Pill, {
          key: 'bgm',
          ok: state.bgm,
          onClick: onBgm,
        }, 'Bangumi ' + (state.bgm ? '可用' : '不可用')),
        h(Pill, {
          key: 'nyaa',
          ok: state.nyaa,
          onClick: onNyaa,
        }, 'Nyaa ' + (state.nyaa ? '可用' : '不可用')),
        // 新搜索源的状态气泡（Anime Garden / Bangumi Moe / dmhy / ACG.RIP / AniBT）
        ...(Array.isArray(state.sourceStatus) ? state.sourceStatus : []).map((s) => h(Pill, {
          key: s.id,
          ok: s.ok,
          title: s.reason || '点击设置镜像',
          onClick: () => onSource?.(s.id),
        }, `${s.label} ${s.ok ? '可用' : '不可用'}`)),
      ];
      // 第二行：工具状态（下载器 / 压制器 / ffmpeg）
      const toolPills = [
        h(Pill, {
          key: 'downloader',
          ok: state.downloader?.ok,
          onClick: onDownloader,
        }, state.downloader?.ok
          ? `${state.downloader?.type === 'qbittorrent' ? 'qBittorrent' : 'BitComet'} 已连接`
          : '下载器 未连接'),
        h(Pill, {
          key: 'mkv',
          ok: state.mkv?.ok,
          onClick: onMkv,
        }, state.mkv?.ok
          ? `MKVToolNix ${state.mkv.version || ''}`.trim()
          : 'MKVToolNix 不可用'),
        h(Pill, {
          key: 'ffmpeg',
          ok: state.ffmpeg?.ok,
          onClick: onFfmpeg,
        }, state.ffmpeg?.ok
          ? `ffmpeg ${state.ffmpeg.version || ''}`.trim()
          : 'ffmpeg 不可用'),
      ];
      return h('div', {
        style: { ...panel, display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', marginBottom: 12 },
      },
        h('div', { style: rowStyle }, ...netPills),
        h('div', { style: rowStyle }, ...toolPills));
    }

    /** "N new episodes" banner; only clickable when there is something to see. */
    function UpdateBanner({ updateStatus, onClick }) {
      const count = updateStatus?.count || 0;
      const titles = updateStatus?.titles || [];
      const text = count === 0
        ? '暂无订阅更新'
        : (count <= 2
          ? `您订阅的 ${titles.slice(0, 2).map((t) => `《${t}》`).join('、')} 有更新`
          : `您订阅的 ${count} 部番剧有更新`);
      const color = count === 0
        ? 'var(--dsw-alias-success, #2f9e44)'
        : (count <= 2 ? 'var(--dsw-alias-warning, #f08c00)' : 'var(--dsw-alias-danger, #e03131)');
      return h('div', {
        title: count === 0 ? text : text + '（点击查看详情）',
        onClick: count === 0 ? undefined : onClick,
        style: {
          ...panel, padding: '8px 12px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8,
          whiteSpace: 'nowrap', overflow: 'hidden', cursor: count === 0 ? 'default' : 'pointer',
        },
      },
        h('span', {
          style: {
            width: 10, height: 10, borderRadius: '50%', background: color, flex: '0 0 auto',
            boxShadow: count === 0 ? 'none' : `0 0 6px ${color}`,
          },
        }),
        h('span', { style: { fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis' } }, text));
    }

    /** Seven-column weekly schedule. */
    function WeekGrid({ byDay, onOpen, onSilent, onUnsubscribe }) {
      return h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 8 } },
        WEEK.map((label) => {
          const items = byDay.get(label) || [];
          return h('div', { key: label, style: { ...panel, padding: '10px 10px 12px', minHeight: 150 } },
            h('div', { style: { fontWeight: 600, marginBottom: 8, fontSize: 13 } }, label),
            items.length === 0
              ? h('div', { style: muted }, '—')
              : items.map((item) => h('div', {
                key: item.id,
                onClick: () => onOpen(item),
                style: {
                  padding: '9px 10px', borderRadius: 8, marginBottom: 22, cursor: 'pointer',
                  background: 'var(--dsw-alias-surface-2, rgba(128,128,128,.08))',
                },
              },
                h('div', { style: { fontSize: 13, lineHeight: 1.35 } }, item.title),
                (item.subgroups || []).length === 0
                  ? h('div', { style: { ...muted, marginTop: 4 } }, '任意字幕组')
                  : item.subgroups.map((g, i) => h('div', { key: (g.subgroupId || '') + i, style: { ...muted, marginTop: 4 } },
                    `${g.name} · 已到 ${g.lastSeen}${item.peakEpisode ? ` / 全番 ${item.peakEpisode}` : ''}`)),
                h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
                  h('button', { style: { fontSize: 11, padding: '2px 7px' }, onClick: (e) => { e.stopPropagation(); onSilent(item); } }, '静默'),
                  h('button', { style: { fontSize: 11, padding: '2px 7px' }, onClick: (e) => { e.stopPropagation(); onUnsubscribe(item); } }, '取消订阅')))));
        }));
    }

    /** Source blocks: Mikan browsing + the unified resource search panel. */
    function SourceModules({ state, busy, onOpenSeason, onSeasonPicker, search, onSearch }) {
      const list = search.sources || [];
      // 只按探测出来的可用状态筛选（不看代理/直连）；未知状态的先不显示
      const visible = list.filter((s) => sourceAvailable(s, state));
      const active = visible.find((s) => s.id === search.source) || visible[0] || { id: '', filters: [] };
      const has = (f) => (active.filters || []).includes(f);
      const setFilter = (key, value) => {
        const next = { ...(search.filters || {}) };
        if (value === '' || value == null) delete next[key];
        else next[key] = value;
        search.setFilters(next);
      };
      const fv = (key) => (search.filters && search.filters[key]) || '';
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, marginTop: 18 } },
        state?.mikanOk !== false ? h('div', { style: { ...panel, padding: '12px 14px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 } },
            h('img', { src: API + '/assets/mikan.png', width: 20, height: 20, alt: '', style: { borderRadius: 4 } }),
            h('span', { style: { fontWeight: 600, fontSize: 13 } }, '蜜柑计划')),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('button', { onClick: onOpenSeason, disabled: Boolean(busy) }, '当季浏览'),
            h('button', { onClick: onSeasonPicker, disabled: Boolean(busy) }, '往季浏览')))
          : null,
        h('div', { style: { ...panel, padding: '12px 14px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 } },
            h('span', { style: { fontWeight: 600, fontSize: 13 } }, '资源搜索')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('select', {
              value: active.id || '',
              onChange: (e) => search.setSource(e.target.value),
              title: '搜索源',
              style: { padding: '6px 8px' },
            }, visible.length === 0
              ? h('option', { value: '' }, '没有可用源')
              : visible.map((s) => h('option', { key: s.id, value: s.id }, s.label))),
            h('div', { style: { position: 'relative', flex: 1, minWidth: 180 } },
              h('input', {
                value: search.query,
                onChange: (e) => search.setQuery(e.target.value),
                onKeyDown: (e) => { if (e.key === 'Enter' && active.id) onSearch(active.id); },
                placeholder: '中文 / 日文 / 英文均可',
                style: {
                  width: '100%', boxSizing: 'border-box', padding: '6px 26px 6px 8px',
                },
              }),
              search.query
                ? h('button', {
                  title: '清除',
                  onClick: () => search.setQuery(''),
                  style: {
                    position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)',
                    width: 18, height: 18, padding: 0, borderRadius: '50%', lineHeight: '16px',
                    fontSize: 13, cursor: 'pointer', border: 'none',
                    background: 'transparent', color: 'inherit', opacity: 0.6,
                  },
                }, '×')
                : null),
            h('button', {
              onClick: () => onSearch(active.id),
              disabled: busy === 'source' || !active.id,
            }, busy === 'source' ? '检索中…' : '检索')),
          // 筛选项随源能力变化：有 filterOptions 的下拉，没有的给输入框
          (active.filters || []).length > 0 ? h('div', {
            style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 },
          },
            (active.filters || []).map((key) => {
              const options = (active.filterOptions || {})[key];
              const label = (active.filterLabels || {})[key] || FILTER_LABELS[key] || key;
              // 字幕组 / 发布者这类字段给输入框 + 建议（datalist）；其余有选项的用下拉
              if (key === 'fansub' || key === 'publisher' || !Array.isArray(options) || options.length === 0) {
                const listId = 'src-sug-' + key;
                const hasOptions = Array.isArray(options) && options.length > 0;
                return h('span', { key, style: { display: 'inline-flex' } },
                  h('input', {
                    value: fv(key),
                    onChange: (e) => setFilter(key, e.target.value),
                    placeholder: label,
                    list: hasOptions ? listId : undefined,
                    style: { padding: '4px 8px', fontSize: 12, width: 130 },
                  }),
                  hasOptions
                    ? h('datalist', { id: listId }, options.map((o) => h('option', { key: o.value, value: o.value }, o.label)))
                    : null);
              }
              return h('select', {
                key,
                value: fv(key),
                onChange: (e) => setFilter(key, e.target.value),
                title: label,
                style: { padding: '4px 8px', fontSize: 12 },
              },
                h('option', { value: '' }, label + '：全部'),
                options.map((o) => h('option', { key: o.value, value: o.value }, o.label)));
            })) : null));
    }

    /**
     * Silently-followed series, kept out of the week grid.
     *
     * Collapsed by default (state persisted). "管理" opens a dialog instead of
     * expanding inline, grouped by season newest-first, with batch removal.
     * Extra bottom padding keeps controls clear of an IME status bar.
     */
    function SilentList({ items, onRestore, onUnsubscribe, onUnsubscribeMany }) {
      const STORAGE_KEY = 'dsh-mikan:silent-open';
      const [open, setOpen] = useState(() => {
        try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
      });
      const [managing, setManaging] = useState(false);
      // Whether the management dialog groups by season; off by default so the
      // list keeps the subscription order until asked to sort.
      const [grouped, setGrouped] = useState(false);
      const [checked, setChecked] = useState({});
      const [removing, setRemoving] = useState(false);
      useEffect(() => {
        try { localStorage.setItem(STORAGE_KEY, open ? '1' : '0'); } catch { /* ignore */ }
      }, [open]);
      if (!items || items.length === 0) return null;

      const selected = items.filter((it) => checked[it.id]);
      const allChecked = selected.length === items.length;
      const seasonRank = { 冬: 1, 春: 4, 夏: 7, 秋: 10 };

      // Older records only store the season ("秋"), so their year comes from
      // createdAt; newer ones store "2026春" directly.
      const describe = (item) => {
        const raw = String(item.season || '').trim();
        const full = raw.match(/^(\d{4})\s*([春夏秋冬])$/);
        const year = full ? Number(full[1]) : (item.createdAt ? new Date(item.createdAt).getFullYear() : 0);
        const se = full ? full[2] : ((raw.match(/[春夏秋冬]/) || [])[0] || '');
        return { label: (year || '未知') + se, rank: year * 100 + (seasonRank[se] || 0) };
      };
      const groups = [];
      for (const item of items) {
        const d = describe(item);
        let g = groups.find((x) => x.label === d.label);
        if (!g) { g = { label: d.label, rank: d.rank, items: [] }; groups.push(g); }
        g.items.push(item);
      }
      groups.sort((a, b) => b.rank - a.rank);

      const toggleOne = (id) => setChecked((c) => ({ ...c, [id]: !c[id] }));
      const toggleAll = () => {
        if (allChecked) setChecked({});
        else {
          const next = {};
          items.forEach((it) => { next[it.id] = true; });
          setChecked(next);
        }
      };
      const removeSelected = async () => {
        if (selected.length === 0 || removing) return;
        setRemoving(true);
        try {
          if (typeof onUnsubscribeMany === 'function') await onUnsubscribeMany(selected);
          else for (const it of selected) await onUnsubscribe(it);
        } finally {
          setRemoving(false);
          setChecked({});
          setManaging(false);
        }
      };
      const closeManage = () => { setManaging(false); setChecked({}); };

      const small = { fontSize: 11, padding: '2px 7px' };
      return h('div', { style: { marginTop: 18 } },
        h('div', {
          onClick: () => setOpen((v) => !v),
          style: {
            display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', marginBottom: 6,
            cursor: 'pointer', userSelect: 'none',
          },
        },
          h('span', { style: { ...muted, display: 'inline-block', transition: 'transform .15s', transform: open ? 'rotate(90deg)' : 'none' } }, '▸'),
          h('span', { style: { fontWeight: 600, fontSize: 13 } }, '静默关注（' + items.length + '）'),
          h('span', { style: muted }, open ? '已从周表下架，仍会收到更新' : '已收起，点此展开'),
          h('span', { style: { flex: 1 } }),
          h('button', {
            style: small,
            onClick: (e) => { e.stopPropagation(); setChecked({}); setManaging(true); },
          }, '管理')),

        open ? items.map((item) => h('div', { key: item.id, style: row },
          h('span', { style: { flex: 1, fontSize: 13 } }, item.title),
          h('span', { style: muted }, (item.subgroups || []).map((g) => g.name).join('、') || '任意字幕组'),
          h('button', { style: small, onClick: () => onRestore(item) }, '恢复'),
          h('button', { style: small, onClick: () => onUnsubscribe(item) }, '取消订阅'))) : null,

        managing ? h(Overlay, {
          title: '静默管理', onClose: closeManage,
        }, h('div', null,
          h('div', { style: { ...muted, marginBottom: 10 } }, '共 ' + items.length + ' 部' + (grouped ? '，按季度由新到老' : '')),
          h('div', { style: { display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' } },
            h('button', { style: small, onClick: () => setGrouped((v) => !v) }, grouped ? '按订阅顺序' : '按季度排序'),
            h('button', { style: small, onClick: toggleAll }, allChecked ? '取消全选' : '全选'),
            h('button', {
              style: small,
              onClick: removeSelected,
              disabled: removing || selected.length === 0,
            }, removing ? '删除中…' : '删除选中（' + selected.length + '）'),
            h('span', { style: muted }, '取消订阅后不再接收该番更新。')),
          grouped
            ? groups.map((g) => h('div', { key: g.label, style: { marginBottom: 14 } },
              h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6 } }, g.label + '（' + g.items.length + '）'),
              g.items.map((item) => h('div', { key: item.id, style: row },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(checked[item.id]),
                  onChange: () => toggleOne(item.id),
                  style: { margin: 0, flex: '0 0 auto' },
                }),
                h('span', { style: { flex: 1, fontSize: 13 } }, item.title),
                h('span', { style: muted }, (item.subgroups || []).map((s) => s.name).join('、') || '任意字幕组')))))
            : items.map((item) => h('div', { key: item.id, style: row },
              h('input', {
                type: 'checkbox',
                checked: Boolean(checked[item.id]),
                onChange: () => toggleOne(item.id),
                style: { margin: 0, flex: '0 0 auto' },
              }),
              h('span', { style: { flex: 1, fontSize: 13 } }, item.title),
              h('span', { style: muted }, (item.subgroups || []).map((s) => s.name).join('、') || '任意字幕组'))))) : null);
    }

    /** Page title and the top-level actions. */
    function PageHeader({ total, busy, mkvReady, onManual, onMkv, onSettings, onCheck, onRefresh }) {
      return h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 12, flexWrap: 'wrap' } },
        h('h2', { style: { margin: 0, fontSize: 20 } }, '追番助手'),
        h('span', { style: muted }, `${total} 部订阅`),
        h('span', { style: { width: 60, flex: '0 0 auto' } }),
        h('button', { onClick: onManual }, '用户手册'),
        h('button', {
          onClick: onMkv,
          disabled: !mkvReady,
          title: mkvReady ? '' : '压制器不可用：请先在状态气泡里安装并配置 MKVToolNix',
        }, '压制器'),
        h('span', { style: { flex: 1 } }),
        h('button', { onClick: onSettings }, '设置'),
        h('button', { onClick: onCheck, disabled: Boolean(busy) }, busy === 'check' ? '检查中…' : '检查更新'),
        h('button', { onClick: onRefresh, disabled: Boolean(busy) }, '刷新'));
    }

    /** Warning strip shown while the downloader is unreachable. */
    function DownloaderWarning({ show, onClick }) {
      if (!show) return null;
      return h('div', {
        onClick,
        style: {
          ...panel, padding: '8px 12px', marginBottom: 12, cursor: 'pointer',
          borderColor: 'var(--dsw-alias-warning, #f08c00)', color: 'var(--dsw-alias-warning, #f08c00)', fontSize: 13,
        },
      }, '⚠ 下载器未连接 —— 点击查看配置指引');
    }

    /** Full-page failure state with a retry action. */
    function ErrorPage({ error, onRetry }) {
      return h('div', { style: { padding: 24 } },
        h('h2', { style: { margin: '0 0 8px' } }, '追番助手'),
        h('div', { style: muted }, '加载失败：' + error),
        h('button', { onClick: onRetry, style: { marginTop: 12 } }, '重试'));
    }

    function portOfProxy(proxy) {
      const raw = String(proxy || '').trim();
      if (!raw) return '';
      try {
        return new URL(raw.includes('://') ? raw : `http://${raw}`).port || '';
      } catch {
        const digits = raw.replace(/\D/g, '');
        return digits;
      }
    }

    function SchedulePage() {
      /**
       * State is grouped by concern instead of one hook per field. Each group is
       * a plain object; the `setX` helpers below keep the call sites unchanged
       * and accept both a value and an updater function.
       */
      const fieldSetter = (setGroup, key) => (value) => setGroup((group) => ({
        ...group,
        [key]: typeof value === 'function' ? value(group[key]) : value,
      }));

      /**
       * setState 专用：检测「整对象替换」造成的字段丢失。
       *
       * beta.4 的事故是 `setState({ mkv })` 把 downloader/bgm/nyaa 全冲掉，
       * 状态条一片红。直接调 setState 时新旧值的字段数会骤降，这里报警。
       */
      const stateSetter = (setGroup, key) => (value) => setGroup((group) => {
        const prev = group[key];
        const next = typeof value === 'function' ? value(prev) : value;
        if (prev && next && typeof prev === 'object' && typeof next === 'object') {
          const lost = Object.keys(prev).filter((k) => !(k in next));
          if (lost.length > 0) {
            // 开发期断言：正常路径应当用 updater 合并，而不是整体替换
            console.error('[dsh-mikan] setState 覆盖丢失字段:', lost.join(', '));
          }
        }
        return { ...group, [key]: next };
      });

      // Fetched data.
      const [data, setData] = useState({ schedule: null, state: null, updateStatus: null, error: '' });
      const schedule = data.schedule;
      const state = data.state;
      const updateStatus = data.updateStatus;
      const error = data.error;
      const setSchedule = fieldSetter(setData, 'schedule');
      const setState = stateSetter(setData, 'state');
      const setUpdateStatus = fieldSetter(setData, 'updateStatus');
      const setError = fieldSetter(setData, 'error');

      // Transient UI state.
      const [ui, setUi] = useState({
        busy: '', notice: '', dialog: null, scanResult: null, mkvData: null,
        // 封面压制独立状态：封面路径、扫描出的视频、勾选的视频、文件名过滤词
        mkvCover: '', coverVideos: null, coverPicked: {}, coverFilter: '',
        coverStaging: '', coverCollapsed: {}, coverBrowse: null, browseInput: '',
        // B 站缓存转换：扫描缓存目录，勾选后合并成 MP4
        biliOpen: false, biliData: null, biliPicked: {}, biliFilter: '', biliCollapsed: {},
        // 手动配对：视频（单选）+ 字幕（多选）→ 先攒成组合，最后统一压制
        manualOpen: false, manualFiles: null, manualVideo: '', manualSubs: {},
        manualFilter: '', manualCollapsed: {}, manualPairs: [],
      });
      const busy = ui.busy;
      const notice = ui.notice;
      const dialog = ui.dialog;
      const scanResult = ui.scanResult;
      const mkvData = ui.mkvData;
      const mkvCover = ui.mkvCover;
      const coverVideos = ui.coverVideos;
      const coverPicked = ui.coverPicked;
      const coverFilter = ui.coverFilter;
      const coverStaging = ui.coverStaging;
      const coverCollapsed = ui.coverCollapsed;
      const coverBrowse = ui.coverBrowse;
      const browseInput = ui.browseInput;
      const manualOpen = ui.manualOpen;
      const manualFiles = ui.manualFiles;
      const manualVideo = ui.manualVideo;
      const manualSubs = ui.manualSubs;
      const manualFilter = ui.manualFilter;
      const manualCollapsed = ui.manualCollapsed;
      const manualPairs = ui.manualPairs;
      const biliOpen = ui.biliOpen;
      const biliData = ui.biliData;
      const biliPicked = ui.biliPicked;
      const biliFilter = ui.biliFilter;
      const biliCollapsed = ui.biliCollapsed;
      const setBusy = fieldSetter(setUi, 'busy');
      const setNotice = fieldSetter(setUi, 'notice');
      const setDialog = fieldSetter(setUi, 'dialog');
      const setScanResult = fieldSetter(setUi, 'scanResult');
      const setMkvData = fieldSetter(setUi, 'mkvData');
      const setMkvCover = fieldSetter(setUi, 'mkvCover');
      const setCoverVideos = fieldSetter(setUi, 'coverVideos');
      const setCoverPicked = fieldSetter(setUi, 'coverPicked');
      const setCoverFilter = fieldSetter(setUi, 'coverFilter');
      const setCoverStaging = fieldSetter(setUi, 'coverStaging');
      const setCoverCollapsed = fieldSetter(setUi, 'coverCollapsed');
      const setCoverBrowse = fieldSetter(setUi, 'coverBrowse');
      const setBrowseInput = fieldSetter(setUi, 'browseInput');
      const setManualOpen = fieldSetter(setUi, 'manualOpen');
      const setManualFiles = fieldSetter(setUi, 'manualFiles');
      const setManualVideo = fieldSetter(setUi, 'manualVideo');
      const setManualSubs = fieldSetter(setUi, 'manualSubs');
      const setManualFilter = fieldSetter(setUi, 'manualFilter');
      const setManualCollapsed = fieldSetter(setUi, 'manualCollapsed');
      const setManualPairs = fieldSetter(setUi, 'manualPairs');
      const setBiliOpen = fieldSetter(setUi, 'biliOpen');
      const setBiliData = fieldSetter(setUi, 'biliData');
      const setBiliPicked = fieldSetter(setUi, 'biliPicked');
      const setBiliFilter = fieldSetter(setUi, 'biliFilter');
      const setBiliCollapsed = fieldSetter(setUi, 'biliCollapsed');

      /** 扫描 B 站缓存目录：拿到可转换的音视频对。 */
      const scanBili = useCallback(async () => {
        setBusy('bili-scan');
        try {
          const r = await getJson('/bili-scan');
          if (!r.ok) { setNotice(r.reason || '扫描失败'); setBiliData(null); return; }
          setBiliData(r);
          setBiliPicked({});
          setBiliOpen(true);
          setNotice(`扫描到 ${r.counts?.pairs || 0} 组音视频（共 ${r.counts?.m4s || 0} 个 m4s）`);
        } catch (e) { setNotice('扫描失败：' + e.message); } finally { setBusy(''); }
      }, []);

      /** 把勾选（或全部）的条目合并成 MP4。 */
      const runBiliConvert = useCallback(async (onlyPicked) => {
        const all = biliData?.items || [];
        if (all.length === 0) { setNotice('没有可转换的条目'); return; }
        const chosen = onlyPicked
          ? all.filter((it) => biliPicked[it.video || it.audio])
          : all;
        const targets = chosen.length > 0 ? chosen : all;
        if (targets.length === 0) { setNotice('先勾选要转换的条目'); return; }
        setBusy('bili-run');
        try {
          let done = 0;
          let failed = 0;
          const BATCH = 10;
          for (let i = 0; i < targets.length; i += BATCH) {
            const batch = targets.slice(i, i + BATCH);
            setNotice(`转换中 ${i + 1}-${Math.min(i + BATCH, targets.length)} / ${targets.length}…`);
            const r = await postJson('/bili-convert', {
              root: biliData.root,
              items: batch.map((it) => ({ title: it.title, video: it.video, audio: it.audio })),
            });
            if (!r.ok && !r.results) {
              failed += batch.length;
              setNotice(`失败：${r.reason || '未知原因'}`);
              continue;
            }
            for (const item of r.results || []) {
              if (item.ok) done += 1; else failed += 1;
            }
          }
          setNotice(`转换完成：${done}/${targets.length}${failed ? `，失败 ${failed}` : ''}`);
          setBiliPicked({});
        } catch (e) { setNotice('转换失败：' + e.message); } finally { setBusy(''); }
      }, [biliData, biliPicked]);

      /** 把当前选择加进组合列表（不压制）。 */
      const addManualPair = useCallback(() => {
        const video = String(manualVideo || '');
        const subs = Object.keys(manualSubs).filter((k) => manualSubs[k]);
        if (!video) { setNotice('先选一个视频'); return; }
        if (subs.length === 0) { setNotice('至少选一条字幕'); return; }
        setManualPairs([...(manualPairs || []), { video, subtitles: subs }]);
        setManualVideo('');
        setManualSubs({});
        setNotice(`已加入组合（共 ${(manualPairs || []).length + 1} 组）`);
      }, [manualVideo, manualSubs, manualPairs]);

      /** 压制所有已组的组合（每批 10 个）。 */
      const runAllManualPairs = useCallback(async () => {
        const all = manualPairs || [];
        if (all.length === 0) { setNotice('还没有加入任何组合'); return; }
        setBusy('manual-run');
        const results = [];
        let failed = 0;
        try {
          const BATCH = 10;
          for (let i = 0; i < all.length; i += BATCH) {
            const batch = all.slice(i, i + BATCH);
            setNotice(`压制中 ${i + 1}-${Math.min(i + BATCH, all.length)} / ${all.length}…`);
            const r = await postJson('/mkv-process', { pairs: batch, cover: '' });
            if (!r.ok && !r.results) {
              failed += batch.length;
              setNotice(`第 ${i + 1} 批失败：${r.reason || '未知原因'}`);
              continue;
            }
            for (const item of r.results || []) {
              results.push(item);
              if (!item.ok) failed += 1;
            }
          }
          const done = results.filter((x) => x.ok).length;
          setNotice(`压制完成：${done}/${all.length}${failed ? `，失败 ${failed}` : ''}`);
          // 成功的组合从列表里移除，失败的保留下来方便重试
          const failedVideos = new Set(results.filter((x) => !x.ok).map((x) => x.video));
          setManualPairs(all.filter((p) => failedVideos.has(p.video)));
        } catch (e) { setNotice('压制失败：' + e.message); } finally { setBusy(''); }
      }, [manualPairs]);

      /** 打开手动配对面板，拉全量视频/字幕列表。 */
      const openManual = useCallback(async () => {
        setBusy('manual-open');
        try {
          const r = await getJson('/mkv-files');
          if (!r.ok) { setNotice(r.reason || '读取失败'); return; }
          setManualFiles({ videos: r.videos || [], subtitles: r.subtitles || [], staging: r.staging || '' });
          setManualVideo('');
          setManualSubs({});
          setManualOpen(true);
        } catch (e) { setNotice('读取失败：' + e.message); } finally { setBusy(''); }
      }, []);

      /** 打开封面目录浏览：dir 为空时列出盘符。 */
      const browseCovers = useCallback(async (dir) => {
        try {
          const r = await getJson('/fs-list' + (dir ? '?dir=' + encodeURIComponent(dir) : ''));
          setBrowseInput(r.dir || dir || '');
          if (!r.ok) { setCoverBrowse({ dir: r.dir || dir, reason: r.reason, dirs: [], files: [], parent: null, home: r.home || '' }); return; }
          setCoverBrowse({ dir: r.dir, parent: r.parent, dirs: r.dirs || [], files: r.files || [], home: r.home || '' });
        } catch (e) {
          setCoverBrowse({ dir: dir || '', reason: e.message, dirs: [], files: [], parent: null, home: '' });
        }
      }, []);

      // Dialog form inputs.
      const [form, setForm] = useState({
        proxy: '', mikan: '', bgm: '', nyaa: '', savePath: '', interval: '', namePref: 'cn', indexInfo: null,
        biliPath: '', srcbase: '',
      });
      const proxyInput = form.proxy;
      const mikanBaseInput = form.mikan;
      const bgmBaseInput = form.bgm;
      const nyaaBaseInput = form.nyaa;
      const savePathInput = form.savePath;
      const intervalInput = form.interval;
      const namePrefInput = form.namePref;
      const indexInfo = form.indexInfo;
      const biliPathInput = form.biliPath;
      const srcBaseInput = form.srcbase;
      const setProxyInput = fieldSetter(setForm, 'proxy');
      const setMikanBaseInput = fieldSetter(setForm, 'mikan');
      const setBgmBaseInput = fieldSetter(setForm, 'bgm');
      const setNyaaBaseInput = fieldSetter(setForm, 'nyaa');
      const setSavePathInput = fieldSetter(setForm, 'savePath');
      const setIntervalInput = fieldSetter(setForm, 'interval');
      const setNamePrefInput = fieldSetter(setForm, 'namePref');
      const setIndexInfo = fieldSetter(setForm, 'indexInfo');
      const setBiliPathInput = fieldSetter(setForm, 'biliPath');
      const setSrcBaseInput = fieldSetter(setForm, 'srcbase');

      // Browse stack: current level, expanded season groups, language grouping,
      // and the batch-download target/statistics.
      const [browser, setBrowser] = useState({
        browse: null, expanded: {}, groupByLang: false, batchTarget: null, batchStats: null,
      });
      const browse = browser.browse;
      const expanded = browser.expanded;
      const groupByLang = browser.groupByLang;
      const batchTarget = browser.batchTarget;
      const batchStats = browser.batchStats;
      const setBrowse = fieldSetter(setBrowser, 'browse');
      const setExpanded = fieldSetter(setBrowser, 'expanded');
      const setGroupByLang = fieldSetter(setBrowser, 'groupByLang');
      const setBatchTarget = fieldSetter(setBrowser, 'batchTarget');
      const setBatchStats = fieldSetter(setBrowser, 'batchStats');

      // 统一资源搜索：源可切换，筛选项按源声明的 filters 变化。
      const [srcSearch, setSrcSearch] = useState({
        source: 'mikan', query: '', filters: {}, results: null, showing: 30, sources: [],
      });
      const srcSource = srcSearch.source;
      const srcQuery = srcSearch.query;
      const srcFilters = srcSearch.filters;
      const srcResults = srcSearch.results;
      const srcShowing = srcSearch.showing;
      const srcSources = srcSearch.sources;
      const setSrcSource = fieldSetter(setSrcSearch, 'source');
      const setSrcQuery = fieldSetter(setSrcSearch, 'query');
      const setSrcFilters = fieldSetter(setSrcSearch, 'filters');
      const setSrcResults = fieldSetter(setSrcSearch, 'results');
      const setSrcShowing = fieldSetter(setSrcSearch, 'showing');
      const setSrcSources = fieldSetter(setSrcSearch, 'sources');

      // 选中的源不可用（被菜单隐藏）时，自动落到第一个可用源
      useEffect(() => {
        if (!srcSources.length) return;
        const available = srcSources.filter((s) => sourceAvailable(s, state));
        if (available.length === 0) return;
        if (!available.some((s) => s.id === srcSource)) setSrcSource(available[0].id);
      }, [srcSources, srcSource, state?.mikanOk, state?.nyaa, state?.sourceStatus]);

      // 更新检查的节流窗口：跟着本次硬直走（硬直 5 秒 → 冷却 7.5 秒），
      // 频繁切面板不会反复触发更新请求。
      const updateCheckRef = useRef({ lastAt: 0 });

      const load = useCallback(async ({ autoCheck = false, forceRefresh = false } = {}) => {
        const startedAt = Date.now();
        try {
          const stateUrl = forceRefresh ? '/state?refresh=1' : '/state';
          // 这轮故意让页面等一下（硬直挡掉手快的操作）——这是本插件的特色，不得不品。
          // 硬直结束时四份数据必须一起到位：订阅、环境、压制器、更新摘要。
          // 之前压制器是后台补的、更新检查受 5 分钟阈值限制，所以经常
          // 硬直结束后状态还是不完整，得手动再刷一次。
          const [s, st, mkv, ff, up, srcList] = await Promise.all([
            getJson('/schedule'),
            getJson(stateUrl).catch(() => null),
            getJson('/mkv-status').catch(() => null),
            getJson('/ffmpeg-status').catch(() => null),
            getJson('/status').catch(() => null),
            getJson('/source-list').catch(() => null),
          ]);
          setSchedule(s);
          if (srcList?.ok && Array.isArray(srcList.sources)) setSrcSources(srcList.sources);
          setState((prev) => ({
            ...(prev || {}),
            ...(st || {}),
            ...(mkv ? { mkv } : {}),
            ...(ff ? { ffmpeg: ff } : {}),
          }));
          if (up) setUpdateStatus(up);
          // 新源状态现在随 /state 一起返回（sourceStatus 字段），所有气泡一次渲染到位
          setError('');

          // 更新检查每次进页面都跑，但放后台：不延长硬直，完成后摘要自己更新。
          // 节流窗口 = 本次硬直 × 1.5（下限 3 秒），避免频繁切面板反复联网。
          if (autoCheck && (up?.subscriptions || 0) > 0) {
            const now = Date.now();
            const hardStopMs = now - startedAt;
            const windowMs = Math.max(3000, Math.round(hardStopMs * 1.5));
            if (now - updateCheckRef.current.lastAt >= windowMs) {
              updateCheckRef.current.lastAt = now;
              postJson(MIKAN + '/check')
                .then(() => getJson('/status'))
                .then((next) => { if (next) setUpdateStatus(next); })
                .catch(() => { /* keep the previous digest */ });
            }
          }
        } catch (e) {
          setError(e.message);
        }
      }, []);

      useEffect(() => { load({ autoCheck: true }); }, [load]);

      // The page stays mounted while the user switches between panels, so a
      // fresh mount is not guaranteed when they come back. Refresh only while the
      // tab is actually visible: no polling at all in the background, and an
      // immediate refresh the moment the tab becomes visible again.
      useEffect(() => {
        let timer = null;
        const start = () => {
          if (timer) return;
          timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30000);
        };
        const stop = () => {
          if (timer) { clearInterval(timer); timer = null; }
        };
        const onVisibility = () => {
          if (document.visibilityState === 'visible') {
            load();
            start();
          } else {
            stop();
          }
        };
        if (document.visibilityState === 'visible') start();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          stop();
          document.removeEventListener('visibilitychange', onVisibility);
        };
      }, [load]);

      // Panel switching hides this subtree instead of unmounting it, so watch the
      // container's visibility: becoming visible again means the user just
      // opened the tracker. That counts as an explicit visit, so it forces a
      // fresh environment probe instead of reading the cached one.
      const rootRef = useRef(null);
      useEffect(() => {
        const el = rootRef.current;
        if (!el || typeof IntersectionObserver === 'undefined') return undefined;
        let hidden = false;
        const observer = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) { hidden = true; continue; }
            if (hidden) {
              hidden = false;
              // 先取缓存立刻显示（切换不卡），同时后台强制探测，
              // 几秒后状态条自己更新，用户不用盯着转圈。
              load();
              load({ forceRefresh: true });
            }
          }
        });
        observer.observe(el);
        return () => observer.disconnect();
      }, [load]);

      const bridge = useCallback(async () => {
        setBusy('bridge');
        setNotice('');
        try {
          const r = await postJson('/bridge', { input: proxyInput });
          setNotice(r.ok ? `已桥接：${r.proxy}` : `失败：${r.reason}`);
          // 代理变了，必须重新探测环境
          await load({ forceRefresh: true });
        } catch (e) { setNotice('桥接失败：' + e.message); } finally { setBusy(''); }
      }, [proxyInput, load]);

      const saveProxy = useCallback(async () => {
        setBusy('proxy');
        try {
          const raw = proxyInput.trim();
          const value = raw ? (/^\d+$/.test(raw) ? `http://127.0.0.1:${raw}` : raw) : '';
          await postJson('/config', { proxy: value });
          const r = await getJson('/state?refresh=1');
          setState(r);
          setNotice(r.mode === 'proxy' ? `代理已生效：端口 ${portOfProxy(r.proxy)}` : '代理不可用，仍为直连');
        } catch (e) {
          setNotice('保存失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [proxyInput]);

      const disconnect = useCallback(async () => {
        setBusy('disconnect');
        try { await postJson('/disconnect'); setNotice('已断开，回到直连模式'); await load({ forceRefresh: true }); }
        catch (e) { setNotice('断开失败：' + e.message); } finally { setBusy(''); }
      }, [load]);

      const runScan = useCallback(async () => {
        setBusy('scan');
        try {
          const r = await postJson('/downloader-scan');
          setScanResult(r);
          const label = r.type === 'qbittorrent' ? 'qBittorrent' : 'BitComet';
          if (r.ok) setNotice(r.switched ? `已切换并连接 ${label}：端口 ${r.port}` : `已连接 ${label}：端口 ${r.port}`);
          else setNotice(r.reason);
          await load();
        } catch (e) {
          setNotice('检测失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [load]);

      const switchTo = useCallback(async (type) => {
        setBusy('switch');
        try {
          await postJson('/config', { downloader: type });
          await load();
          const r = await postJson('/downloader-scan');
          setScanResult(r);
          const label = r.type === 'qbittorrent' ? 'qBittorrent' : 'BitComet';
          if (r.ok) setNotice(`已切换并连接 ${label}：端口 ${r.port}`);
          else setNotice(r.reason);
          await load();
        } catch (e) {
          setNotice('切换失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [load]);

      const download = useCallback(async (hash, label) => {
        setBusy('download');
        try {
          const r = await postJson('/download', { hashes: [hash] });
          setNotice(r.ok ? `已加入下载：${label}` : `下载失败：${r.results?.[0]?.message || r.reason}`);
        } catch (e) { setNotice('下载失败：' + e.message); } finally { setBusy(''); }
      }, []);

      const batchDownload = useCallback(async (lang, label) => {
        if (!browse) return;
        setBusy('batch');
        try {
          const r = await getJson(`${MIKAN}/works?bangumiId=${encodeURIComponent(browse.bangumiId)}&subgroupId=${encodeURIComponent(browse.subgroupId || '')}&subgroupName=${encodeURIComponent(browse.subgroupName || '')}&limit=500`);
          const list = r.items || [];
          const candidates = list.filter((w) => lang === 'all' || (w.subtitle || 'multi') === lang);
          if (candidates.length === 0) {
            setNotice(`没有「${label}」的作品`);
            return;
          }
          const res = await postJson('/download', { hashes: candidates.map((w) => w.hash) });
          setNotice(res.ok
            ? `已批量加入 ${candidates.length} 个「${label}」任务`
            : `批量下载部分失败：${res.results?.find((x) => !x.added)?.message || '未知错误'}`);
        } catch (e) {
          setNotice('批量下载失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [browse]);

      const runSourceSearch = useCallback(async (sourceId) => {
        const q = srcQuery.trim();
        if (!q) {
          setNotice('请输入关键词');
          return;
        }
        // 菜单里不可用的源会被隐藏；此时用传入的可用源，避免还用着隐藏的旧选择
        const source = (typeof sourceId === 'string' && sourceId) || srcSource || 'mikan';
        setBusy('source');
        try {
          const params = new URLSearchParams({ source, q, limit: '60' });
          for (const [k, v] of Object.entries(srcFilters || {})) {
            if (v !== '' && v != null) params.set(k, String(v));
          }
          const r = await getJson('/source-search?' + params.toString());
          if (!r.ok) {
            setNotice(r.reason || '检索失败');
            return;
          }
          const items = r.items || [];
          const usedTerm = r.searchTerm && r.searchTerm !== q ? r.searchTerm : '';
          setSrcResults({
            source: r.source || source,
            items,
            total: r.total ?? items.length,
            keyword: q,
            usedTerm,
            translated: Boolean(usedTerm),
            series: r.series || [],
          });
          setSrcShowing(30);
          setDialog({ type: 'source-results' });
        } catch (e) {
          setNotice('检索失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [srcQuery, srcSource, srcFilters]);

      /** 把一条搜索结果加入点单：有 hash 直接用，nyaa 这类没有 hash 的先去详情页取。 */
      const addSourceToOrder = useCallback(async (item) => {
        setBusy('source-add');
        try {
          let hash = item.hash || '';
          if (!hash && item.source === 'nyaa' && item.id) {
            const detail = await getJson(`/nyaa-hash?id=${encodeURIComponent(item.id)}`);
            if (!detail.ok || !detail.hash) {
              setNotice(`取 hash 失败：${detail.reason || '未知'}`);
              return;
            }
            hash = detail.hash;
          }
          if (!hash && item.source === 'acgrip' && item.id) {
            const detail = await getJson(`/acgrip-hash?id=${encodeURIComponent(item.id)}`);
            if (!detail.ok || !detail.hash) {
              setNotice(`取 hash 失败：${detail.reason || '未知'}`);
              return;
            }
            hash = detail.hash;
          }
          if (!hash) {
            setNotice('这条结果没有 hash，无法加入点单');
            return;
          }
          await postJson('/order/add', {
            items: [{ hash, title: item.title, size: fmtBytes(item.size), episode: item.episode || '' }],
          });
          setNotice(`已加入点单：${String(item.title || '').slice(0, 40)}`);
          window.dispatchEvent(new Event(CHANGED_EVENT));
        } catch (e) {
          setNotice('加入点单失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, []);

      const checkUpdates = useCallback(async () => {        setBusy('check');
        setNotice('');
        try {
          const r = await postJson(MIKAN + '/check');
          setDialog({ type: 'check', title: '更新检查', updates: r.updates || [] });
          window.dispatchEvent(new Event(CHANGED_EVENT));
          await load();
        } catch (e) { setNotice('检查失败：' + e.message); } finally { setBusy(''); }
      }, [load]);

      const ack = useCallback(async () => {
        try { await postJson('/ack'); } catch { /* ignore */ }
        setDialog(null);
        window.dispatchEvent(new Event(CHANGED_EVENT));
        await load();
      }, [load]);

      const setSilent = useCallback(async (item, silent) => {
        setBusy('silent');
        try {
          await postJson(MIKAN + '/silent', { id: item.id, silent });
          setNotice(silent ? `已静默：${item.title}` : `已恢复：${item.title}`);
          window.dispatchEvent(new Event(CHANGED_EVENT));
          await load();
        } catch (e) { setNotice('操作失败：' + e.message); } finally { setBusy(''); }
      }, [load]);

      const unsubscribe = useCallback(async (item) => {
        setBusy('unsub');
        try {
          await postJson(MIKAN + '/unsubscribe', { id: item.id });
          setNotice(`已取消订阅：${item.title}`);
          window.dispatchEvent(new Event(CHANGED_EVENT));
          await load();
        } catch (e) { setNotice('取消失败：' + e.message); } finally { setBusy(''); }
      }, [load]);

      const unsubscribeMany = useCallback(async (items) => {
        if (!items || items.length === 0) return;
        setBusy('unsub');
        try {
          const ids = items.map((it) => it.id);
          const r = await postJson(MIKAN + '/unsubscribe-many', { ids });
          setNotice(r.ok
            ? `已取消订阅 ${r.removed} 部静默番剧`
            : `取消订阅失败（0 / ${ids.length}）`);
          window.dispatchEvent(new Event(CHANGED_EVENT));
          await load();
        } finally { setBusy(''); }
      }, [load]);

      /* ---------- browse (three levels) ---------- */

      const openSeason = useCallback(async (year, season) => {
        const now = new Date();
        const month = now.getMonth() + 1;
        const curSeason = month <= 3 ? '冬' : month <= 6 ? '春' : month <= 9 ? '夏' : '秋';
        const y = year || now.getFullYear();
        const s = season || curSeason;
        setDialog({ type: 'browse' });
        setBrowse({ level: 'season', year: y, season: s, loading: true, groups: [] });
        try {
          const r = await getJson(`${MIKAN}/season-list?year=${y}&season=${encodeURIComponent(s)}`);
          setBrowse({ level: 'season', year: y, season: s, loading: false, groups: r.groups || [] });
        } catch (e) {
          setBrowse({ level: 'season', year: y, season: s, loading: false, groups: [], error: e.message });
        }
      }, []);

      const openBangumi = useCallback(async (id, title, ctx) => {
        setDialog({ type: 'browse' });
        setBrowse({ level: 'bangumi', bangumiId: id, title, loading: true, subgroups: [], season: ctx?.season, year: ctx?.year, weekday: ctx?.weekday });
        try {
          const r = await getJson(`${MIKAN}/bangumi-info?bangumiId=${encodeURIComponent(id)}&title=${encodeURIComponent(title || '')}`);
          setBrowse({
            level: 'bangumi', bangumiId: id, title: r.title || title, season: ctx?.season, year: ctx?.year,
            weekday: r.weekday || ctx?.weekday || '', startDate: r.startDate || '', airDate: r.airDate || '',
            subgroups: r.subgroups || [], hasWorks: r.hasWorks, loading: false,
          });
        } catch (e) {
          setBrowse((b) => ({ ...b, loading: false, error: e.message }));
        }
      }, []);

      const openWorks = useCallback(async (id, title, subgroup, ctx) => {
        setBrowse((b) => ({
          ...b, level: 'works', bangumiId: id, title, season: ctx?.season, year: ctx?.year,
          weekday: ctx?.weekday || b?.weekday || '',
          subgroupId: subgroup.subgroupId, subgroupName: subgroup.name, loading: true, works: [],
        }));
        try {
          const r = await getJson(`${MIKAN}/works?bangumiId=${encodeURIComponent(id)}&subgroupId=${encodeURIComponent(subgroup.subgroupId || '')}&subgroupName=${encodeURIComponent(subgroup.name || '')}&limit=30`);
          setBrowse((b) => ({ ...b, loading: false, works: r.items || [], total: r.total || 0, limit: 30, counts: r.counts || null }));
        } catch (e) {
          setBrowse((b) => ({ ...b, loading: false, works: [], error: e.message }));
        }
      }, []);

      /**
       * 返回上一级：works → bangumi → season → 关闭浏览。
       * 面包屑也能点，但层级深了不好点中，单独给一个按钮。
       */
      const goBackLevel = useCallback(() => {
        const b = browse;
        if (!b) return;
        if (b.level === 'works') {
          openBangumi(b.bangumiId, b.title, b);
        } else if (b.level === 'bangumi') {
          if (b.year && b.season) openSeason(b.year, b.season);
          else { setDialog(null); setBrowse(null); }
        } else {
          setDialog(null);
          setBrowse(null);
        }
      }, [browse, openBangumi, openSeason]);

      const subscribeGroup = useCallback(async (subgroup) => {
        if (!browse?.bangumiId || !subgroup) return;
        setBusy('subscribe');
        try {
          const r = await postJson(MIKAN + '/subscribe-group', {
            bangumiId: browse.bangumiId,
            title: browse.title,
            season: browse.season || '',
            weekday: browse.weekday || '',
            subgroupId: subgroup.subgroupId || '',
            subgroupName: subgroup.name,
          });
          setNotice(`已订阅：${browse.title} · ${subgroup.name}（从第 ${r.lastSeen} 集开始）`);
          window.dispatchEvent(new Event(CHANGED_EVENT));
          await load();
        } catch (e) { setNotice('订阅失败：' + e.message); } finally { setBusy(''); }
      }, [browse, load]);

      const isSubscribed = useCallback((subgroup) => {
        const list = schedule ? [...(schedule.days || []).flatMap((d) => d.items), ...(schedule.silent || [])] : [];
        const sub = list.find((s) => s.bangumiId === browse?.bangumiId);
        return Boolean(sub && sub.subgroups.some((g) => g.subgroupId === subgroup.subgroupId || g.name === subgroup.name));
      }, [schedule, browse]);

      const loadMoreWorks = useCallback(async () => {
        if (!browse) return;
        const next = Math.min((browse.limit || 30) + 30, browse.total || 0);
        try {
          const r = await getJson(`${MIKAN}/works?bangumiId=${encodeURIComponent(browse.bangumiId)}&subgroupId=${encodeURIComponent(browse.subgroupId || '')}&subgroupName=${encodeURIComponent(browse.subgroupName || '')}&limit=${next}`);
          setBrowse((b) => ({ ...b, works: r.items || [], total: r.total || 0, limit: next }));
        } catch (e) {
          setNotice('加载更多失败：' + e.message);
        }
      }, [browse]);

      const showAllWorks = useCallback(async () => {
        if (!browse) return;
        try {
          const r = await getJson(`${MIKAN}/works?bangumiId=${encodeURIComponent(browse.bangumiId)}&subgroupId=${encodeURIComponent(browse.subgroupId || '')}&subgroupName=${encodeURIComponent(browse.subgroupName || '')}&limit=500`);
          setBrowse((b) => ({ ...b, works: r.items || [], total: r.total || 0, limit: r.displayed || 500 }));
        } catch (e) {
          setNotice('加载失败：' + e.message);
        }
      }, [browse]);

      const openBatch = useCallback(async (bangumiId, title, subgroup, ctx) => {
        setBatchTarget({
          bangumiId,
          title,
          subgroupId: subgroup.subgroupId,
          subgroupName: subgroup.name,
          season: ctx?.season,
          year: ctx?.year,
        });
        setBatchStats(null);
        setDialog({ type: 'batch' });
        try {
          const r = await getJson(`${MIKAN}/works?bangumiId=${encodeURIComponent(bangumiId)}&subgroupId=${encodeURIComponent(subgroup.subgroupId || '')}&subgroupName=${encodeURIComponent(subgroup.name || '')}&limit=500`);
          const list = r.items || [];
          setBatchStats({
            all: list.length,
            simp: list.filter((w) => (w.subtitle || 'multi') === 'simp').length,
            trad: list.filter((w) => (w.subtitle || 'multi') === 'trad').length,
            multi: list.filter((w) => (w.subtitle || 'multi') === 'multi').length,
            items: list,
          });
        } catch (e) {
          setNotice('加载作品失败：' + e.message);
        }
      }, []);

      const runBatch = useCallback(async (lang, label) => {
        if (!batchStats?.items) return;
        const candidates = batchStats.items.filter((w) => lang === 'all' || (w.subtitle || 'multi') === lang);
        if (candidates.length === 0) {
          setNotice(`没有「${label}」的作品`);
          return;
        }
        setBusy('batch');
        try {
          const res = await postJson('/download', { hashes: candidates.map((w) => w.hash) });
          setNotice(res.ok
            ? `已批量加入 ${candidates.length} 个「${label}」任务`
            : `批量下载部分失败：${res.results?.find((x) => !x.added)?.message || '未知错误'}`);
          setDialog(null);
        } catch (e) {
          setNotice('批量下载失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [batchStats]);

      const refreshEnv = useCallback(async () => {
        setBusy('env');
        try {
          const r = await getJson('/state?refresh=1');
          setState(r);
          setNotice(r.mikanOk
            ? `蜜柑可达：${String(r.mikan || '').replace(/^https?:\/\//, '')}`
            : '蜜柑不可达，请检查网络或配置镜像');
        } catch (e) {
          setNotice('检测失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, []);

      const saveMikanBase = useCallback(async () => {
        setBusy('mikan');
        try {
          await postJson('/config', { mikanBase: mikanBaseInput.trim() });
          const r = await getJson('/state?refresh=1');
          setState(r);
          setNotice(r.mikanOk
            ? `已保存并连接：${String(r.mikan || '').replace(/^https?:\/\//, '')}`
            : '已保存，但该镜像当前不可达');
        } catch (e) {
          setNotice('保存失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [mikanBaseInput]);

      const saveBgmBase = useCallback(async () => {
        setBusy('bgm');
        try {
          await postJson('/config', { bgmBase: bgmBaseInput.trim() });
          const r = await getJson('/state?refresh=1');
          setState(r);
          setNotice(r.bgm ? 'Bangumi 已连接' : 'Bangumi 不可用（需要代理，或填一个国内可达的镜像）');
        } catch (e) {
          setNotice('保存失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [bgmBaseInput]);

      const saveNyaaBase = useCallback(async () => {
        setBusy('nyaa');
        try {
          await postJson('/config', { nyaaBase: nyaaBaseInput.trim() });
          const r = await getJson('/state?refresh=1');
          setState(r);
          setNotice(r.nyaa ? 'Nyaa 已连接' : 'Nyaa 不可用（需要代理，或填一个可用的镜像）');
        } catch (e) {
          setNotice('保存失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [nyaaBaseInput]);

      // 新源的镜像：保存 <id>Base 后刷新该源状态
      const saveSourceBase = useCallback(async (id) => {
        setBusy('source-base');
        try {
          await postJson('/config', { [id + 'Base']: srcBaseInput.trim() });
          const st = await getJson('/source-status?refresh=1');
          if (st?.ok) setState((prev) => ({ ...(prev || {}), sourceStatus: st.sources || [] }));
          const fresh = await getJson('/state').catch(() => null);
          if (fresh) setState((prev) => ({ ...(prev || {}), ...fresh }));
          const now = (st?.sources || []).find((x) => x.id === id);
          setNotice(now?.ok
            ? '已保存并连接'
            : `已保存，但该源当前不可用${now?.reason ? '：' + now.reason : ''}`);
        } catch (e) {
          setNotice('保存失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, [srcBaseInput]);

      const refreshSourceStatus = useCallback(async () => {
        setBusy('source-base');
        try {
          const st = await getJson('/source-status?refresh=1');
          if (st?.ok) setState((prev) => ({ ...(prev || {}), sourceStatus: st.sources || [] }));
        } catch (e) {
          setNotice('检测失败：' + e.message);
        } finally {
          setBusy('');
        }
      }, []);

      /* ---------- render ---------- */

      if (error) {
        return h(ErrorPage, { error, onRetry: () => load() });
      }

      const days = schedule?.days || [];
      const total = schedule?.total ?? 0;
      const silentList = schedule?.silent || [];
      const byDay = new Map(days.map((d) => [d.label, d.items]));

      const breadcrumb = (() => {
        if (!browse) return null;
        const parts = [];
        const seasonLabel = `${browse.year || ''}${browse.season || ''}`;
        if (browse.level === 'season') {
          parts.push(h('strong', { key: 's' }, seasonLabel || '季度概览'));
        } else {
          parts.push(h('a', {
            key: 's', href: '#', onClick: (e) => { e.preventDefault(); openSeason(browse.year, browse.season); },
            style: { cursor: 'pointer', opacity: 0.75 },
          }, seasonLabel || '季度概览'));
          parts.push(h('span', { key: 'x1', style: muted }, '›'));
          if (browse.level === 'bangumi') {
            parts.push(h('strong', { key: 'b' }, browse.title));
          } else {
            parts.push(h('a', {
              key: 'b', href: '#', onClick: (e) => { e.preventDefault(); openBangumi(browse.bangumiId, browse.title, browse); },
              style: { cursor: 'pointer', opacity: 0.75 },
            }, browse.title));
            parts.push(h('span', { key: 'x2', style: muted }, '›'));
            parts.push(h('strong', { key: 'w' }, browse.subgroupName));
          }
        }
        return parts;
      })();

      function renderSeasonBrowse() {
        if (browse.loading) return h('div', { style: muted }, '加载中…');
        if (browse.error) return h('div', { style: muted }, browse.error);
        return h('div', null,
          browse.groups.map((g) => {
            const open = expanded[g.label];
            return h('div', { key: g.label, style: { marginBottom: 16 } },
              h('div', {
                onClick: () => setExpanded((p) => ({ ...p, [g.label]: !open })),
                style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '6px 0', fontWeight: 600, fontSize: 13 },
              },
                h('span', null, g.label),
                h('span', { style: muted }, `(${g.count})`),
                h('span', { style: { ...muted, marginLeft: 'auto' } }, open ? '▾' : '▸')),
              open ? g.items.map((it) => h('div', {
                key: it.id,
                onClick: () => openBangumi(it.id, it.title, browse),
                style: { ...row, cursor: 'pointer', fontSize: 13, paddingLeft: 10 },
              }, it.title)) : null,
            );
          }));
      }

      function renderBangumiBrowse() {
        if (browse.loading) return h('div', { style: muted }, '加载中…');
        if (browse.error) return h('div', { style: muted }, browse.error);
        const when = [browse.weekday, browse.startDate ? `开播 ${browse.startDate}` : (browse.airDate ? `开播 ${browse.airDate}` : '')].filter(Boolean).join(' · ');
        return h('div', null,
          h('div', { style: { ...muted, marginBottom: 10 } }, when || '开播时间未知'),
          browse.subgroups.length === 0
            ? h('div', { style: muted }, '这个番还没有字幕组上传作品。')
            : browse.subgroups.map((s) => h('div', { key: (s.subgroupId || '') + s.name, style: row },
              h('span', { style: { flex: 1, fontSize: 13 } }, s.name),
              h('button', {
                disabled: busy === 'subscribe' || isSubscribed(s),
                onClick: () => subscribeGroup(s),
              }, isSubscribed(s) ? '✓ 已订阅' : '订阅'),
              h('button', { onClick: () => openBatch(browse.bangumiId, browse.title, s, browse) }, '批量下载'),
              h('button', { onClick: () => openWorks(browse.bangumiId, browse.title, s, browse) }, '查看作品'))));
      }

      function renderWorkItem(w) {
        return h('div', { key: w.hash, style: row },
          h('div', { style: { flex: 1 } },
            h('div', { style: { fontSize: 13, lineHeight: 1.35 } },
              h('span', {
                style: {
                  fontSize: 11, padding: '1px 5px', borderRadius: 4, marginRight: 6, border,
                  color: SUB_COLOR[w.subtitle] || SUB_COLOR.multi,
                },
              }, SUB_LABEL[w.subtitle] || '多'),
              `[${w.episode || '?'}] ${w.title}`),
            h('div', { style: muted }, `${w.size} · ${w.hash.slice(0, 8)}…`)),
          h('button', { disabled: busy === 'download', onClick: () => download(w.hash, `第 ${w.episode} 集`) }, '下载'));
      }

      function renderWorksBrowse() {
        const sub = { subgroupId: browse.subgroupId, name: browse.subgroupName };
        const buckets = [
          ['simp', '简体'],
          ['trad', '繁体'],
          ['multi', '多字幕 / 生肉 / 未知'],
        ];
        const items = browse.works || [];
        const counts = browse.counts || {
          all: items.length,
          simp: items.filter((w) => (w.subtitle || 'multi') === 'simp').length,
          trad: items.filter((w) => (w.subtitle || 'multi') === 'trad').length,
          multi: items.filter((w) => (w.subtitle || 'multi') === 'multi').length,
        };
        const grouped = buckets.map(([key, label]) => ({
          key,
          label,
          items: items.filter((w) => (w.subtitle || 'multi') === key),
        }));
        return h('div', null,
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' } },
            h('button', {
              disabled: busy === 'subscribe' || isSubscribed(sub),
              onClick: () => subscribeGroup(sub),
            }, isSubscribed(sub) ? '✓ 已订阅本组' : '订阅本组'),
            h('button', {
              onClick: () => setGroupByLang((v) => !v),
              style: groupByLang
                ? { borderColor: 'var(--dsw-alias-accent, #4c8dff)', color: 'var(--dsw-alias-accent, #4c8dff)' }
                : undefined,
            }, groupByLang ? '✓ 按语言分组' : '按语言分组'),
            h('span', { style: { flex: 1 } }),
            h('button', { disabled: Boolean(busy) || counts.all === 0, onClick: () => batchDownload('all', '全部') }, `全部下载（${counts.all}）`),
            h('button', { disabled: Boolean(busy) || counts.simp === 0, onClick: () => batchDownload('simp', '简中') }, `简中（${counts.simp}）`),
            h('button', { disabled: Boolean(busy) || counts.trad === 0, onClick: () => batchDownload('trad', '繁中') }, `繁中（${counts.trad}）`),
            h('button', { disabled: Boolean(busy) || counts.multi === 0, onClick: () => batchDownload('multi', '多字幕') }, `多字幕（${counts.multi}）`)),
          browse.loading
            ? h('div', { style: muted }, '加载中…')
            : (browse.error
              ? h('div', { style: muted }, browse.error)
              : (items.length === 0
                ? h('div', { style: muted }, '这个字幕组还没有上传作品。')
                : (groupByLang
                  ? grouped.map((g) => h('div', { key: g.key, style: { marginBottom: 18 } },
                    h('div', {
                      style: {
                        fontWeight: 600, fontSize: 13, marginBottom: 6,
                        color: SUB_COLOR[g.key] || 'inherit',
                      },
                    }, `${g.label}（${g.items.length}）`),
                    g.items.length === 0
                      ? h('div', { style: muted }, '—')
                      : g.items.map(renderWorkItem)))
                  : items.map(renderWorkItem)))),
          items.length > 0 && items.length < (browse.total || 0)
            ? h('div', { style: { display: 'flex', gap: 8, justifyContent: 'center', marginTop: 14 } },
              h('button', { onClick: loadMoreWorks, disabled: Boolean(busy) },
                `显示更多（已显示 ${items.length} / 共 ${browse.total}）`),
              h('button', { onClick: showAllWorks, disabled: Boolean(busy) },
                `显示全部（${browse.total}）`))
            : null);
      }

      // Extra bottom padding keeps the last row clear of an IME status bar.
      return h('div', { ref: rootRef, style: { padding: '18px 22px 64px', overflow: 'auto', height: '100%' } },
        h(PageHeader, {
          total,
          busy,
          onManual: () => setDialog({ type: 'manual' }),
          mkvReady: Boolean(state?.mkv?.ok),
          onMkv: () => setDialog({ type: 'mkv' }),
          onSettings: () => {
            setSavePathInput(state?.savePath || '');
            setIntervalInput(String(state?.checkIntervalMinutes ?? 30));
            setNamePrefInput(state?.namePreference || 'cn');
            setBiliPathInput(state?.biliCachePath || '');
            setIndexInfo(null);
            setDialog({ type: 'settings' });
          },
          onCheck: checkUpdates,
          onRefresh: () => load({ forceRefresh: true }),
        }),

        h(StatusPills, {
          state,
          onProxy: () => { setProxyInput(portOfProxy(state?.proxy)); setDialog({ type: 'proxy' }); },
          onMikan: () => { setMikanBaseInput(state?.mikanCustom || ''); setDialog({ type: 'mikan' }); },
          onBgm: () => { setBgmBaseInput(state?.bgmCustom || ''); setDialog({ type: 'bgm' }); },
          onNyaa: () => { setNyaaBaseInput(state?.nyaaCustom || ''); setDialog({ type: 'nyaa' }); },
      onSource: (id) => { setSrcBaseInput(state?.sourceBases?.[id] || ''); setDialog({ type: 'source-base', source: id }); },
          onDownloader: () => setDialog({ type: 'downloader' }),
          onMkv: () => setDialog({ type: state?.mkv?.ok ? 'mkv' : 'mkv-guide' }),
          onFfmpeg: () => setDialog({ type: state?.ffmpeg?.ok ? 'mkv' : 'ffmpeg-guide' }),
        }),

        h(DownloaderWarning, {
          show: Boolean(state) && !state.downloader?.ok,
          onClick: () => setDialog({ type: 'guide', title: '下载器连接指引' }),
        }),

        h(UpdateBanner, {
          updateStatus,
          onClick: () => setDialog({ type: 'updates', title: '新集更新' }),
        }),

        notice ? h('div', { style: { ...muted, marginBottom: 12 } }, notice) : null,

        h(WeekGrid, {
          byDay,
          onOpen: (item) => openBangumi(item.bangumiId, item.title, { weekday: item.weekday, season: item.season }),
          onSilent: (item) => setSilent(item, true),
          onUnsubscribe: (item) => unsubscribe(item),
        }),

        h(SourceModules, {
          state,
          busy,
          onOpenSeason: () => openSeason(),
          onSeasonPicker: () => setDialog({ type: 'season-picker' }),
          search: {
            source: srcSource, setSource: setSrcSource,
            query: srcQuery, setQuery: setSrcQuery,
            filters: srcFilters, setFilters: setSrcFilters,
            sources: srcSources,
          },
          onSearch: runSourceSearch,
        }),

        h(SilentList, {
          items: silentList,
          onRestore: (item) => setSilent(item, false),
          onUnsubscribe: (item) => unsubscribe(item),
          onUnsubscribeMany: (items) => unsubscribeMany(items),
        }),

        total === 0 && silentList.length === 0
          ? h('div', { style: { ...muted, marginTop: 16 } }, '还没有订阅。点「浏览季度」找番剧，或去对话里说「追某某番的某个字幕组」。')
          : h('div', { style: { ...muted, marginTop: 12 } }, '点番剧卡片可查看字幕组与作品；卡片上可「静默」或「取消订阅」。'),

        dialog && dialog.type === 'season-picker' ? h(SeasonPickerDialog, {
          onPick: openSeason,
          onClose: () => setDialog(null),
        }) : null,

        dialog && dialog.type === 'browse' && browse ? h(Overlay, {
          title: breadcrumb,
          onClose: () => { setDialog(null); setBrowse(null); },
          actions: h('button', {
            onClick: goBackLevel,
            style: { fontSize: 12, whiteSpace: 'nowrap' },
          }, '返回上一级'),
        }, browse.level === 'season' ? renderSeasonBrowse() : browse.level === 'bangumi' ? renderBangumiBrowse() : renderWorksBrowse()) : null,

        dialog && dialog.type === 'updates' ? h(Overlay, {
          title: '新集更新', onClose: () => setDialog(null),
        }, h('div', null,
          (updateStatus?.details || []).length === 0
            ? h('div', { style: muted }, '暂无新集。')
            : (updateStatus.details || []).map((u) => h('div', { key: u.id + u.subgroupName, style: { marginBottom: 16 } },
              h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6 } },
                `${u.title} · ${u.subgroupName}`,
                h('span', { style: { ...muted, marginLeft: 8 } }, `已到 ${u.lastSeen}${u.peak ? ` / 全番 ${u.peak}` : ''}`)),
              (u.episodes || []).map((e, i) => h('div', { key: i, style: row },
                h('div', { style: { flex: 1 } },
                  h('div', { style: { fontSize: 13, lineHeight: 1.35 } }, e.title),
                  h('div', { style: muted }, `${e.size} · ${String(e.hash || '').slice(0, 8)}…`)),
                h('button', { onClick: () => download(e.hash, `${u.title} 第${e.episode}集`) }, '下载'))))),
          h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18 } },
            h('button', { onClick: () => setDialog(null) }, '暂时挂起'),
            h('button', { onClick: ack }, '我知道了')))) : null,

        dialog && dialog.type === 'check' ? h(Overlay, {
          title: '更新检查', onClose: () => setDialog(null),
        }, h('div', null,
          (dialog.updates || []).length === 0
            ? h('div', { style: muted }, '没有新集。')
            : dialog.updates.map((u) => h('div', { key: u.id + u.subgroupName, style: { marginBottom: 14 } },
              h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6 } }, `${u.title} · ${u.subgroupName}`),
              (u.episodes || []).map((e, i) => h('div', { key: i, style: row },
                h('div', { style: { flex: 1 } },
                  h('div', { style: { fontSize: 13 } }, e.title),
                  h('div', { style: muted }, `${e.size}`)),
                h('button', { onClick: () => download(e.hash, `${u.title} 第${e.episode}集`) }, '下载'))))))) : null,

        dialog && dialog.type === 'batch' && batchTarget ? h(Overlay, {
          title: `批量下载 · ${batchTarget.title} / ${batchTarget.subgroupName}`, onClose: () => setDialog(null),
        }, h('div', null,
          batchStats
            ? h('div', null,
              h('div', { style: { ...muted, marginBottom: 12 } },
                `共 ${batchStats.all} 个作品 · 简中 ${batchStats.simp} · 繁中 ${batchStats.trad} · 多字幕 ${batchStats.multi}`),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('button', {
                  disabled: Boolean(busy) || batchStats.all === 0,
                  onClick: () => runBatch('all', '全部'),
                }, `全部下载（${batchStats.all}）`),
                h('button', {
                  disabled: Boolean(busy) || batchStats.simp === 0,
                  onClick: () => runBatch('simp', '简中'),
                }, `简中（${batchStats.simp}）`),
                h('button', {
                  disabled: Boolean(busy) || batchStats.trad === 0,
                  onClick: () => runBatch('trad', '繁中'),
                }, `繁中（${batchStats.trad}）`),
                h('button', {
                  disabled: Boolean(busy) || batchStats.multi === 0,
                  onClick: () => runBatch('multi', '多字幕'),
                }, `多字幕（${batchStats.multi}）`)))
            : h('div', { style: muted }, '加载作品中…'),
          h('div', { style: { ...muted, marginTop: 12 } }, '没有对应语言的作品会置灰。'))) : null,

        dialog && dialog.type === 'source-results' && srcResults ? h(Overlay, {
          title: `资源搜索 · ${srcResults.keyword}${srcResults.usedTerm ? ` → ${srcResults.usedTerm}` : ''}`,
          onClose: () => { setDialog(null); setSrcResults(null); },
        }, h('div', null,
          h('div', { style: { ...muted, marginBottom: 10 } },
            `来源：${srcResults.source || '—'} · 共 ${srcResults.total} 条${srcResults.translated ? `（已转换为 ${srcResults.usedTerm} 后检索）` : ''}`),
          (srcResults.items || []).length === 0
            ? h('div', { style: muted }, '没有结果。可以换个名称试试，中文、日文、英文都可以。')
            : h('div', null,
              srcResults.items.slice(0, srcShowing).map((it, i) => h('div', { key: it.id || i, style: row },
                h('div', { style: { flex: 1 } },
                  h('div', { style: { fontSize: 13, lineHeight: 1.35 } }, it.title),
                  h('div', { style: muted },
                    [
                      it.source ? '[' + it.source + (it.provider ? '/' + it.provider : '') + ']' : '',
                      it.type || it.category || '',
                      fmtBytes(it.size),
                      it.publisher || '',
                      it.date ? String(it.date).slice(0, 10) : '',
                      it.seeders ? '做种 ' + it.seeders : '',
                    ].filter(Boolean).join(' · '))),
                h('button', { disabled: Boolean(busy), onClick: () => addSourceToOrder(it) },
                  busy === 'source-add' ? '处理中…' : '加入点单'))),
              srcResults.items.length > srcShowing
                ? h('div', { style: { display: 'flex', gap: 8, justifyContent: 'center', marginTop: 14 } },
                  h('button', { onClick: () => setSrcShowing((n) => n + 30) },
                    `显示更多（已显示 ${Math.min(srcShowing, srcResults.items.length)} / ${srcResults.total}）`),
                  h('button', { onClick: () => setSrcShowing(srcResults.items.length) },
                    `显示全部（${srcResults.total}）`))
                : null))) : null,

        dialog && dialog.type === 'manual' ? h(ManualDialog, { onClose: () => setDialog(null) }) : null,

        dialog && dialog.type === 'ffmpeg-guide' ? h(Overlay, {
          title: '安装 ffmpeg', onClose: () => setDialog(null),
        }, h('div', { style: { fontSize: 13, lineHeight: 1.9 } },
          h('div', null, '给 MP4 加封面需要 ffmpeg（MP4 没有附件机制，只能重新封装）。'),
          h('div', { style: { ...muted, marginTop: 4 } }, 'MKV 封面不需要它，只有 mp4 才用得上。'),

          h('div', { style: { marginTop: 12, fontWeight: 600 } }, '方式一：winget（Windows 10 及以上）'),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 } },
            h('code', {
              style: {
                flex: 1, padding: '6px 8px', borderRadius: 6,
                background: 'var(--dsw-alias-surface-2, rgba(128,128,128,.12))',
                fontSize: 12, userSelect: 'all',
              },
            }, 'winget install Gyan.FFmpeg'),
            h('button', {
              onClick: () => {
                navigator.clipboard?.writeText('winget install Gyan.FFmpeg')
                  .then(() => setNotice('已复制安装命令'))
                  .catch(() => setNotice('复制失败，请手动选中命令'));
              },
            }, '复制')),

          h('div', { style: { marginTop: 12, fontWeight: 600 } }, '方式二：官网下载'),
          h('div', { style: muted }, 'https://ffmpeg.org/download.html'),

          h('div', { style: { marginTop: 12, fontWeight: 600 } }, '装好后'),
          h('div', { style: muted }, '安装版一般能被自动检测；便携版请在设置里填 ffmpeg.exe 的完整路径。'),

          h('div', { style: { display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' } },
            h('button', { onClick: () => setDialog({ type: 'settings' }) }, '去设置填路径'),
            h('button', {
              onClick: async () => {
                const r = await getJson('/ffmpeg-status').catch(() => null);
                if (r?.ok) {
                  setState((prev) => ({ ...(prev || {}), ffmpeg: r }));
                  setNotice(`ffmpeg ${r.version || ''} 已就绪`.trim());
                  setDialog(null);
                } else {
                  setNotice('仍未检测到 ffmpeg');
                }
              },
            }, '重新检测')))) : null,

        dialog && dialog.type === 'mkv-guide' ? h(Overlay, {
          title: '安装 MKVToolNix', onClose: () => setDialog(null),
        }, h('div', { style: { fontSize: 13, lineHeight: 1.9 } },
          h('div', null, '压制器需要 MKVToolNix（免费开源）。'),

          h('div', { style: { marginTop: 12, fontWeight: 600 } }, '方式一：winget（Windows 10 及以上）'),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 } },
            h('code', {
              style: {
                flex: 1, padding: '6px 8px', borderRadius: 6,
                background: 'var(--dsw-alias-surface-2, rgba(128,128,128,.12))',
                fontSize: 12, userSelect: 'all',
              },
            }, 'winget install --id MKVToolNix.MKVToolNix'),
            h('button', {
              onClick: () => {
                navigator.clipboard?.writeText('winget install --id MKVToolNix.MKVToolNix')
                  .then(() => setNotice('已复制安装命令'))
                  .catch(() => setNotice('复制失败，请手动选中命令'));
              },
            }, '复制')),

          h('div', { style: { marginTop: 12, fontWeight: 600 } }, '方式二：官网下载'),
          h('div', { style: muted }, 'https://mkvtoolnix.download/'),

          h('div', { style: { marginTop: 12, fontWeight: 600 } }, '装好后让插件找到它'),
          h('div', { style: muted }, '安装版一般能被自动检测；便携版请在设置里直接填 mkvmerge.exe 的完整路径。'),

          h('div', { style: { display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' } },
            h('button', { onClick: () => setDialog({ type: 'settings' }) }, '去设置填路径'),
            h('button', {
              onClick: async () => {
                const r = await getJson('/mkv-status').catch(() => null);
                if (r?.ok) { setState((prev) => ({ ...(prev || {}), mkv: r })); setDialog({ type: 'mkv' }); }
                else setNotice('仍未检测到 MKVToolNix');
              },
            }, '重新检测')))) : null,

          dialog && dialog.type === 'mkv' ? h(Overlay, {
            title: 'MKV 压制器', onClose: () => { setDialog(null); setMkvData(null); },
          }, h('div', { style: { paddingBottom: 24 } },
            h('div', { style: { ...muted, marginBottom: 10 } },
              `MKVToolNix ${state?.mkv?.version || '已就绪'}，输出到「${state?.savePath || '中转站'}\\压制后\\<番名>\\`),
            h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 8 } }, '字幕压制'),
            h('div', { style: { ...muted, marginBottom: 10, fontSize: 12 } },
              '把外挂字幕嵌成软字幕轨道，重新封装到「压制后」目录，不改原文件。'),
            h('div', { style: { display: 'flex', gap: 8, marginBottom: 12 } },
            h('button', {
              onClick: async () => {
                setBusy('mkv-scan');
                try {
                  const r = await getJson('/mkv-scan');
                  if (!r.ok) { setNotice(r.reason || '扫描失败'); return; }
                  setMkvData(r);
                  setNotice(`扫描 ${r.counts?.videos || 0} 个视频、${r.counts?.subtitles || 0} 个字幕，自动匹配 ${r.matchedCount || 0} 组`);
                } catch (e) { setNotice('扫描失败：' + e.message); } finally { setBusy(''); }
              },
              disabled: Boolean(busy),
            }, busy === 'mkv-scan' ? '扫描中…' : '扫描中转站'),
            h('button', {
              onClick: async () => {
                if (!mkvData || !mkvData.matched || mkvData.matched.length === 0) {
                  setNotice('没有可压制的自动匹配条目');
                  return;
                }
                const all = mkvData.matched.map((m) => ({
                  video: m.video,
                  subtitles: m.subtitles || (m.subtitle ? [m.subtitle] : []),
                }));
                // 每次提交 10 个，批间留一点空隙让主进程缓一缓。
                const BATCH = 10;
                setBusy('mkv-run');
                const results = [];
                let failed = 0;
                try {
                  for (let i = 0; i < all.length; i += BATCH) {
                    const batch = all.slice(i, i + BATCH);
                    setNotice(`压制中 ${i + 1}-${Math.min(i + BATCH, all.length)} / ${all.length}…`);
                    const r = await postJson('/mkv-process', {
                      pairs: batch,
                      cover: mkvCover,
                    });
                    if (!r.ok && !r.results) {
                      failed += batch.length;
                      setNotice(`第 ${i + 1} 批失败：${r.reason || '未知原因'}`);
                      continue;
                    }
                    for (const item of r.results || []) {
                      results.push(item);
                      if (!item.ok) failed += 1;
                    }
                  }
                  const done = results.filter((x) => x.ok).length;
                  setNotice(`压制完成：${done}/${all.length}${failed ? `，失败 ${failed}` : ''}`);
                } catch (e) { setNotice('压制失败：' + e.message); } finally { setBusy(''); }
              },
              disabled: Boolean(busy) || !mkvData,
            }, busy === 'mkv-run' ? '压制中…' : '开始压制')),
          mkvData ? (() => {
            const auto = (mkvData.matched || []);
            const manualCount = mkvData.unmatchedCount || 0;
            return h('div', null,
              h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6 } },
                `自动匹配（${mkvData.matchedCount || 0}）`),
              auto.length === 0
                ? h('div', { style: muted }, '没有能自动匹配的条目')
                : auto.map((m, i) => {
                  const subs = m.subtitles || (m.subtitle ? [m.subtitle] : []);
                  return h('div', { key: 'a' + i, style: { ...row, fontSize: 12 } },
                    h('span', { style: { flex: 1 } }, `${m.series || '?'} EP${m.episode || '?'}`),
                    h('span', { style: muted }, `${subs.length} 条字幕`),
                    h('span', { style: muted }, m.video.split(/[\\/]/).pop()));
                }),
              manualCount > 0 ? h('div', { style: { marginTop: 12 } },
                h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6, color: 'var(--dsw-alias-warning, #f08c00)' } },
                  `需要手动配对（${manualCount}）`),
                h('div', { style: { ...muted, marginBottom: 8 } },
                  '这些文件解析不出番名或集数。点「手动配对」自己挑视频和字幕，一次配一组。'),
                h('button', { onClick: openManual, disabled: Boolean(busy) }, '手动配对')) : null);
          })() : null,
          // 封面压制（独立区块）：只换封面，不解封装、不碰字幕。
          h('div', {
            style: {
              marginTop: 18, paddingTop: 14,
              borderTop: '1px solid var(--dsw-alias-border-1, rgba(128,128,128,.22))',
            },
          },
            h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6 } }, '封面压制'),
            h('div', { style: { ...muted, marginBottom: 8 } },
              '只换封面图片：原地改附件，不重新封装，不动字幕轨道。',
              state?.ffmpeg?.ok
                ? null
                : h('div', { style: { marginTop: 2, color: 'var(--dsw-alias-warning, #f08c00)' } },
                  'ffmpeg 不可用，mp4 封面压制不可用（只能选 mkv）。')),
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              h('span', { style: { width: 52, fontSize: 13 } }, '封面'),
              h('input', {
                value: mkvCover,
                onChange: (e) => setMkvCover(e.target.value),
                placeholder: '封面图片完整路径（jpg / png），或点「浏览」选',
                style: { flex: 1, padding: '5px 8px' },
              }),
              h('button', {
                onClick: () => browseCovers(mkvCover.trim() || ''),
                disabled: Boolean(busy),
              }, '浏览…'),
              h('button', {
                onClick: async () => {
                  setBusy('cover-scan');
                  try {
                    const r = await getJson('/mkv-videos');
                    if (!r.ok) { setNotice(r.reason || '扫描失败'); return; }
                    setCoverVideos(r.videos || []);
                    setCoverStaging(r.staging || '');
                    setCoverPicked({});
                    setCoverFilter('');
                    setCoverCollapsed({});
                    const c = r.counts || {};
                    const parts = [`mkv ${c.mkv || 0} 个`];
                    if (c.mp4) parts.push(`mp4 ${c.mp4} 个（需 ffmpeg 重封装）`);
                    let extra = parts.join('，');
                    if (r.skippedMp4) extra += `；另有 ${r.skippedMp4} 个 mp4 因未装 ffmpeg 未列出`;
                    setNotice(`找到 ${(r.videos || []).length} 个视频（${extra}）`);
                  } catch (e) { setNotice('扫描失败：' + e.message); } finally { setBusy(''); }
                },
                disabled: Boolean(busy),
              }, busy === 'cover-scan' ? '扫描中…' : '扫描视频')),
            // 封面图片浏览器（服务端列目录，能选到工作区外的文件）
            coverBrowse ? h('div', {
              style: {
                marginTop: 8, maxHeight: 280, overflow: 'auto',
                border: '1px solid var(--dsw-alias-border-1, rgba(128,128,128,.22))',
                borderRadius: 6, padding: 8,
              },
            },
              // 快捷入口：常用位置一键跳
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 } },
                h('button', { onClick: () => browseCovers('') }, '磁盘'),
                h('button', { onClick: () => browseCovers((coverBrowse.home || '') + '\\Desktop') }, '桌面'),
                h('button', { onClick: () => browseCovers((coverBrowse.home || '') + '\\Downloads') }, '下载'),
                h('button', { onClick: () => browseCovers((coverBrowse.home || '') + '\\Pictures') }, '图片'),
                coverStaging ? h('button', { onClick: () => browseCovers(coverStaging) }, '中转站') : null),
              // 路径行：上一级 + 可粘贴的路径 + 跳转
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 } },
                h('button', {
                  onClick: () => { if (coverBrowse.parent) browseCovers(coverBrowse.parent); },
                  disabled: !coverBrowse.parent,
                  title: coverBrowse.parent || '已经在最顶层',
                  style: { padding: '3px 8px' },
                }, '↑ 上一级'),
                h('input', {
                  value: browseInput || '',
                  onChange: (e) => setBrowseInput(e.target.value),
                  onKeyDown: (e) => { if (e.key === 'Enter') browseCovers(String(browseInput || '').trim()); },
                  placeholder: '粘贴路径后回车跳转',
                  style: { flex: 1, fontSize: 12, padding: '4px 8px' },
                }),
                h('button', { onClick: () => browseCovers(String(browseInput || '').trim()) }, '跳转'),
                h('button', { onClick: () => setCoverBrowse(null) }, '关闭')),
              coverBrowse.reason
                ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-warning, #f08c00)' } }, coverBrowse.reason)
                : null,
              coverBrowse.dirs.map((d, i) => h('div', {
                key: 'fb-d' + i,
                style: { cursor: 'pointer', fontSize: 12, padding: '2px 0' },
                onClick: () => browseCovers(d.path),
              }, '📁 ' + d.name)),
              coverBrowse.files.length === 0 && coverBrowse.dirs.length === 0 && !coverBrowse.reason
                ? h('div', { style: { ...muted, fontSize: 12 } }, '这个目录没有图片')
                : null,
              coverBrowse.files.map((f, i) => h('div', {
                key: 'fb-f' + i,
                style: { cursor: 'pointer', fontSize: 12, padding: '2px 0' },
                title: f.path,
                onClick: () => { setMkvCover(f.path); setCoverBrowse(null); },
              }, '🖼 ' + f.name + '（' + Math.max(1, Math.round(f.size / 1024)) + ' KB）'))) : null,
            coverVideos ? h('div', { style: { marginTop: 8 } },
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 } },
                h('input', {
                  value: coverFilter || '',
                  onChange: (e) => setCoverFilter(e.target.value),
                  placeholder: `过滤 ${coverVideos.length} 个 mkv 的文件名…`,
                  style: { flex: 1, padding: '4px 8px', fontSize: 12 },
                }),
                h('button', {
                  style: { fontSize: 12, padding: '3px 8px' },
                  onClick: () => {
                    const kw = (coverFilter || '').trim().toLowerCase();
                    const list = kw ? coverVideos.filter((v) => v.toLowerCase().includes(kw)) : coverVideos;
                    const next = { ...coverPicked };
                    for (const v of list) next[v] = true;
                    setCoverPicked(next);
                  },
                }, '全选'),
                h('button', {
                  style: { fontSize: 12, padding: '3px 8px' },
                  onClick: () => setCoverPicked({}),
                }, '清空')),
              h('div', { style: { maxHeight: 260, overflow: 'auto' } },
                groupVideosByDir(coverVideos, coverFilter).map(([dir, files], gi) => {
                  const open = !coverCollapsed[dir];
                  const allPicked = files.every((f) => coverPicked[f]);
                  return h('div', { key: 'g' + gi },
                    h('div', {
                      style: {
                        display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer',
                        fontSize: 12, padding: '3px 0', fontWeight: 600,
                      },
                      onClick: () => setCoverCollapsed({ ...coverCollapsed, [dir]: !coverCollapsed[dir] }),
                    },
                      h('span', { style: { width: 10 } }, open ? '▾' : '▸'),
                      h('span', {
                        style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                        title: dir,
                      }, dirLabel(dir, coverStaging)),
                      h('span', { style: { ...muted, fontWeight: 400 } }, `${files.length} 个`),
                      h('input', {
                        type: 'checkbox',
                        checked: allPicked,
                        title: '选中/取消本目录全部',
                        onClick: (e) => e.stopPropagation(),
                        onChange: (e) => {
                          const next = { ...coverPicked };
                          for (const f of files) next[f] = e.target.checked;
                          setCoverPicked(next);
                        },
                      })),
                    open ? h('div', { style: { paddingLeft: 18 } },
                      files.map((v, i) => h('label', {
                        key: 'cv' + gi + '-' + i,
                        style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, padding: '1px 0' },
                      },
                        h('input', {
                          type: 'checkbox',
                          checked: Boolean(coverPicked[v]),
                          onChange: (e) => setCoverPicked({ ...coverPicked, [v]: e.target.checked }),
                        }),
                        h('span', {
                          style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                          title: v,
                        }, v.split(/[\\/]/).pop()),
                        /\.(mp4|m4v)$/i.test(v)
                          ? h('span', {
                            title: state?.ffmpeg?.ok ? '用 ffmpeg 重封装' : '需要 ffmpeg',
                            style: { flexShrink: 0, fontSize: 11, ...muted },
                          }, state?.ffmpeg?.ok ? 'mp4' : 'mp4·缺ffmpeg')
                          : null))) : null);
                })),
              h('div', { style: { ...muted, marginTop: 4, fontSize: 12 } },
                coverFilter
                  ? `显示 ${coverVideos.filter((v) => v.toLowerCase().includes(coverFilter.trim().toLowerCase())).length} / ${coverVideos.length}，已勾选 ${Object.keys(coverPicked).filter((k) => coverPicked[k]).length} 个`
                  : `共 ${coverVideos.length} 个，已勾选 ${Object.keys(coverPicked).filter((k) => coverPicked[k]).length} 个`)) : null,
            h('div', { style: { display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' } },
              h('button', {
                onClick: async () => {
                  const picked = Object.keys(coverPicked).filter((k) => coverPicked[k]);
                  if (!mkvCover.trim()) { setNotice('先填封面图片路径'); return; }
                  if (picked.length === 0) { setNotice('先勾选要换封面的 MKV'); return; }
                  setBusy('cover-run');
                  try {
                    const r = await postJson('/mkv-cover', { cover: mkvCover.trim(), videos: picked });
                    setNotice(r.ok
                      ? `封面已更换：${r.done}/${r.total}`
                      : `部分失败：${r.done}/${r.total}`);
                  } catch (e) { setNotice('换封面失败：' + e.message); } finally { setBusy(''); }
                },
                disabled: Boolean(busy),
              }, busy === 'cover-run' ? '更换中…' : '开始换封面'),
              coverPicked ? h('span', { style: muted },
                `已勾选 ${Object.keys(coverPicked).filter((k) => coverPicked[k]).length} 个`) : null)),
            // B 站缓存转换：把客户端缓存的 m4s（音视频分离）合回 MP4
            h('div', {
              style: {
                marginTop: 18, paddingTop: 12,
                borderTop: '1px solid var(--dsw-alias-border-1, rgba(128,128,128,.22))',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, 'B站缓存'),
              h('div', { style: { ...muted, marginBottom: 8, fontSize: 12 } },
                '客户端把一路视频和一路音频分开存成 m4s；这里用 ffmpeg 合回 MP4，不重编码。'),
              !state?.ffmpeg?.ok
                ? h('div', { style: { ...muted, fontSize: 12 } },
                  '需要 ffmpeg：装好后这里才会出现按钮（点上方「ffmpeg 不可用」看安装指引）。')
                : h('div', null,
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
                    h('button', { onClick: scanBili, disabled: Boolean(busy) },
                      busy === 'bili-scan' ? '扫描中…' : '扫描B站缓存'),
                    biliData ? h('button', {
                      onClick: () => runBiliConvert(false),
                      disabled: Boolean(busy),
                    }, busy === 'bili-run' ? '转换中…' : `转换全部（${(biliData.items || []).length}）`) : null,
                    biliData ? h('button', {
                      onClick: () => runBiliConvert(true),
                      disabled: Boolean(busy) || Object.keys(biliPicked).filter((k) => biliPicked[k]).length === 0,
                    }, `转换选中（${Object.keys(biliPicked).filter((k) => biliPicked[k]).length}）`) : null,
                    h('button', {
                      onClick: () => { setDialog({ type: 'settings' }); },
                      disabled: Boolean(busy),
                    }, '设置缓存目录')),
                  biliOpen && biliData ? (() => {
                    const all = biliData.items || [];
                    const kw = String(biliFilter || '').trim().toLowerCase();
                    const shown = kw ? all.filter((it) => String(it.title || '').toLowerCase().includes(kw)) : all;
                    const groups = new Map();
                    for (const it of shown) {
                      const key = String(it.video || it.audio || '').replace(/[\\/][^\\/]*$/, '') || '(未知目录)';
                      if (!groups.has(key)) groups.set(key, []);
                      groups.get(key).push(it);
                    }
                    const pickedCount = Object.keys(biliPicked).filter((k) => biliPicked[k]).length;
                    return h('div', null,
                      h('div', { style: { ...muted, marginBottom: 8, fontSize: 12 } },
                        `共 ${all.length} 组，显示 ${shown.length} 组；输出到 ${biliData.outputRoot || ''}`),
                      h('div', { style: { display: 'flex', gap: 6, marginBottom: 8 } },
                        h('input', {
                          value: biliFilter || '',
                          onChange: (e) => setBiliFilter(e.target.value),
                          placeholder: '过滤标题…',
                          style: { flex: 1, fontSize: 12, padding: '4px 8px' },
                        }),
                        h('button', { onClick: () => setBiliPicked({}) }, '清空勾选')),
                      h('div', { style: { maxHeight: 220, overflow: 'auto' } },
                        [...groups.entries()].map(([dir, items], gi) => {
                          const open = !biliCollapsed['b:' + dir];
                          const allOn = items.every((it) => biliPicked[it.video || it.audio]);
                          return h('div', { key: 'bg' + gi },
                            h('div', {
                              style: { cursor: 'pointer', fontSize: 12, padding: '2px 0', fontWeight: 600, display: 'flex', gap: 6, alignItems: 'center' },
                              onClick: () => setBiliCollapsed({ ...biliCollapsed, ['b:' + dir]: !biliCollapsed['b:' + dir] }),
                            },
                              h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: dir },
                                (open ? '▾ ' : '▸ ') + dirLabel(dir, biliData.root || '')),
                              h('span', { style: { ...muted, fontWeight: 400 } }, `${items.length} 组`),
                              h('input', {
                                type: 'checkbox',
                                checked: allOn,
                                title: '选中/取消本目录全部',
                                onClick: (e) => e.stopPropagation(),
                                onChange: (e) => {
                                  const next = { ...biliPicked };
                                  for (const it of items) next[it.video || it.audio] = e.target.checked;
                                  setBiliPicked(next);
                                },
                              })),
                            open ? items.map((it, i) => {
                              const key = it.video || it.audio;
                              return h('label', {
                                key: 'bi' + gi + '-' + i,
                                style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, padding: '1px 0 1px 16px' },
                              },
                                h('input', {
                                  type: 'checkbox',
                                  checked: Boolean(biliPicked[key]),
                                  onChange: (e) => setBiliPicked({ ...biliPicked, [key]: e.target.checked }),
                                }),
                                h('span', {
                                  style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                                  title: it.video || it.audio,
                                }, (it.title || String(it.video || it.audio).split(/[\\/]/).pop()) + (it.complete ? '' : '（缺音频）')),
                                h('span', { style: { ...muted } }, it.size || ''));
                            }) : null);
                        })),
                      pickedCount > 0 ? h('div', { style: { ...muted, marginTop: 6, fontSize: 12 } },
                        `已勾选 ${pickedCount} 组`) : null);
                  })() : null)),
            // 手动配对面板：选一个视频 + 一条或多条字幕 → 压成一个组合
            manualOpen ? h('div', {
              style: {
                marginTop: 14, paddingTop: 12,
                borderTop: '1px solid var(--dsw-alias-border-1, rgba(128,128,128,.22))',
              },
            },
              h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, '手动配对'),
              h('div', { style: { ...muted, marginBottom: 8, fontSize: 12 } },
                '选一个视频 + 一条或多条字幕，压成一个组合；可反复配对。'),
              h('div', { style: { display: 'flex', gap: 6, marginBottom: 8 } },
                h('input', {
                  value: manualFilter || '',
                  onChange: (e) => setManualFilter(e.target.value),
                  placeholder: '过滤文件名（视频和字幕同时过滤）…',
                  style: { flex: 1, fontSize: 12, padding: '4px 8px' },
                })),
              h('div', { style: { fontWeight: 600, fontSize: 12, marginBottom: 4 } },
                '视频（单选）'),
              h('div', { style: { maxHeight: 150, overflow: 'auto', marginBottom: 10 } },
                (manualFiles?.videos || []).length === 0
                  ? h('div', { style: { ...muted, fontSize: 12 } }, '没有视频')
                  : groupVideosByDir(manualFiles.videos, manualFilter).map(([dir, files], gi) => {
                    const open = Boolean(manualCollapsed['v:' + dir]);
                    return h('div', { key: 'mvg' + gi },
                      h('div', {
                        style: { cursor: 'pointer', fontSize: 12, padding: '2px 0', fontWeight: 600 },
                        onClick: () => setManualCollapsed({ ...manualCollapsed, ['v:' + dir]: !manualCollapsed['v:' + dir] }),
                      }, (open ? '▾ ' : '▸ ') + dirLabel(dir, manualFiles.staging) + `（${files.length}）`),
                      open ? files.map((v, i) => h('label', {
                        key: 'mv' + gi + '-' + i,
                        style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, padding: '1px 0 1px 16px' },
                      },
                        h('input', {
                          type: 'radio',
                          name: 'manual-video',
                          checked: manualVideo === v,
                          onChange: () => setManualVideo(v),
                        }),
                        h('span', {
                          style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                          title: v,
                        }, v.split(/[\\/]/).pop()))) : null);
                  })),
              h('div', { style: { fontWeight: 600, fontSize: 12, marginBottom: 4 } },
                '字幕（可多选，按顺序成为多条轨道）'),
              h('div', { style: { maxHeight: 150, overflow: 'auto', marginBottom: 10 } },
                (manualFiles?.subtitles || []).length === 0
                  ? h('div', { style: { ...muted, fontSize: 12 } }, '没有字幕文件')
                  : groupVideosByDir(manualFiles.subtitles, manualFilter).map(([dir, files], gi) => {
                    const open = Boolean(manualCollapsed['s:' + dir]);
                    return h('div', { key: 'msg' + gi },
                      h('div', {
                        style: { cursor: 'pointer', fontSize: 12, padding: '2px 0', fontWeight: 600 },
                        onClick: () => setManualCollapsed({ ...manualCollapsed, ['s:' + dir]: !manualCollapsed['s:' + dir] }),
                      }, (open ? '▾ ' : '▸ ') + dirLabel(dir, manualFiles.staging) + `（${files.length}）`),
                      open ? files.map((s, i) => h('label', {
                        key: 'ms' + gi + '-' + i,
                        style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, padding: '1px 0 1px 16px' },
                      },
                        h('input', {
                          type: 'checkbox',
                          checked: Boolean(manualSubs[s]),
                          onChange: (e) => setManualSubs({ ...manualSubs, [s]: e.target.checked }),
                        }),
                        h('span', {
                          style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                          title: s,
                        }, s.split(/[\\/]/).pop()))) : null);
                  })),
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                h('span', { style: { ...muted, fontSize: 12 } },
                  `当前选择：${manualVideo ? manualVideo.split(/[\\/]/).pop() : '（未选视频）'} + ${Object.keys(manualSubs).filter((k) => manualSubs[k]).length} 条字幕`),
                h('button', { onClick: addManualPair, disabled: Boolean(busy) }, '加入组合')),
              (manualPairs || []).length > 0 ? h('div', { style: { marginTop: 10 } },
                h('div', { style: { fontWeight: 600, fontSize: 12, marginBottom: 4 } },
                  `已组组合（${manualPairs.length}）`),
                h('div', { style: { maxHeight: 120, overflow: 'auto', marginBottom: 8 } },
                  manualPairs.map((p, i) => h('div', {
                    key: 'mp' + i,
                    style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, padding: '1px 0' },
                  },
                    h('span', {
                      style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                      title: p.video,
                    }, `${p.video.split(/[\\/]/).pop()} + ${p.subtitles.length} 条字幕`),
                    h('button', {
                      style: { fontSize: 11, padding: '1px 6px' },
                      onClick: () => setManualPairs(manualPairs.filter((_, j) => j !== i)),
                    }, '移除')))),
                h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                  h('button', { onClick: runAllManualPairs, disabled: Boolean(busy) },
                    busy === 'manual-run' ? '压制中…' : `压制所有组合（${manualPairs.length}）`),
                  h('button', { onClick: () => setManualPairs([]) }, '清空组合'),
                  h('button', { onClick: () => setManualOpen(false) }, '收起')))
                : h('div', { style: { ...muted, marginTop: 8, fontSize: 12 } },
                  '还没有组合：选好视频和字幕后点「加入组合」，全部配完再一起压制。')) : null)) : null,

        dialog && dialog.type === 'settings' ? h(Overlay, {
          title: '设置', onClose: () => setDialog(null),
        }, h('div', null,
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 8 } }, '下载'),
          h('div', { style: row },
            h('span', { style: { width: 96, fontSize: 13 } }, '保存路径'),
            h('input', {
              value: savePathInput,
              onChange: (e) => setSavePathInput(e.target.value),
              placeholder: '例如 D:\\Anime\\下载中转站',
              style: { flex: 1, minWidth: 220, padding: '6px 8px' },
            }),
            h('button', {
              onClick: async () => {
                try {
                  await postJson('/config', { savePath: savePathInput.trim() });
                  await load();
                  setNotice('保存路径已更新');
                } catch (e) { setNotice('保存失败：' + e.message); }
              },
            }, '保存')),
          h('div', { style: { ...muted, margin: '6px 0 16px' } },
            '下载器把任务存到这里；整理工具从「下载中转站」搬运。'),

          h('div', { style: row },
            h('span', { style: { width: 96, fontSize: 13 } }, 'B站缓存'),
            h('input', {
              value: biliPathInput,
              onChange: (e) => setBiliPathInput(e.target.value),
              placeholder: 'B站客户端的下载目录，例如 D:\\Bilibili\\下载',
              style: { flex: 1, minWidth: 220, padding: '6px 8px' },
            }),
            h('button', {
              onClick: async () => {
                try {
                  await postJson('/config', { biliCachePath: biliPathInput.trim() });
                  await load();
                  setNotice('B站缓存目录已更新');
                } catch (e) { setNotice('保存失败：' + e.message); }
              },
            }, '保存')),
          h('div', { style: { ...muted, margin: '6px 0 16px' } },
            '压制器里的「B站缓存」用这个目录：把音视频分离的 m4s 合回 MP4。'),

          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 8 } }, '插件行为'),
          h('div', { style: row },
            h('span', { style: { width: 96, fontSize: 13 } }, '检查间隔'),
            h('input', {
              value: intervalInput,
              onChange: (e) => setIntervalInput(e.target.value),
              style: { width: 80, padding: '6px 8px' },
            }),
            h('span', { style: muted }, '分钟'),
            h('button', {
              onClick: async () => {
                try {
                  await postJson('/config', { checkIntervalMinutes: Number(intervalInput) || 30 });
                  await load();
                  setNotice('检查间隔已更新');
                } catch (e) { setNotice('保存失败：' + e.message); }
              },
            }, '保存')),
          h('div', { style: row },
            h('span', { style: { width: 96, fontSize: 13 } }, '命名方式'),
            h('select', {
              value: namePrefInput,
              onChange: (e) => setNamePrefInput(e.target.value),
              style: { padding: '6px 8px' },
            },
              h('option', { value: 'cn' }, '中文名'),
              h('option', { value: 'jp' }, '日文名'),
              h('option', { value: 'en' }, '英文名'),
              h('option', { value: 'romaji' }, '罗马音')),
            h('button', {
              onClick: async () => {
                try {
                  await postJson('/config', { namePreference: namePrefInput });
                  await load();
                  setNotice('命名方式已更新');
                } catch (e) { setNotice('保存失败：' + e.message); }
              },
            }, '保存')),
          h('div', { style: { ...muted, margin: '6px 0 16px' } },
            '整理时番剧文件夹才用的命名方式。'),

          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 8px' } }, '连接'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('button', { onClick: () => { setProxyInput(portOfProxy(state?.proxy)); setDialog({ type: 'proxy' }); } }, '代理'),
            h('button', { onClick: () => { setMikanBaseInput(state?.mikanCustom || ''); setDialog({ type: 'mikan' }); } }, 'Mikan'),
            h('button', { onClick: () => { setBgmBaseInput(state?.bgmCustom || ''); setDialog({ type: 'bgm' }); } }, 'Bangumi'),
            h('button', { onClick: () => { setNyaaBaseInput(state?.nyaaCustom || ''); setDialog({ type: 'nyaa' }); } }, 'Nyaa'),
            h('button', { onClick: () => setDialog({ type: 'downloader' }) }, '下载器')),

          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 8px' } }, '本地索引'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('button', {
              onClick: async () => {
                setBusy('settings');
                try {
                  const [cat, names] = await Promise.all([getJson('/catalog-status'), getJson('/names-status')]);
                  setIndexInfo({ cat, names });
                } catch (e) { setNotice('读取索引状态失败：' + e.message); } finally { setBusy(''); }
              },
            }, busy === 'settings' ? '读取中…' : '查看状态'),
            h('button', {
              onClick: async () => {
                setBusy('settings');
                try {
                  const r = await postJson('/names-build');
                  setNotice(r.ok ? `名称库已更新：${r.entries} 条` : `更新失败：${r.reason}`);
                } catch (e) { setNotice('更新失败：' + e.message); } finally { setBusy(''); }
              },
            }, '重建名称库')),
          indexInfo ? h('div', { style: { ...muted, marginTop: 8, lineHeight: 1.7 } },
            `季表：${indexInfo.cat.series || 0} 部 / ${indexInfo.cat.seasons || 0} 季`,
            h('br'),
            `名称库：${indexInfo.names.entries || 0} 条${indexInfo.names.updatedAt ? `（更新于 ${String(indexInfo.names.updatedAt).slice(0, 10)}）` : '（未构建）'}`) : null,

          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 8px' } }, '订阅与镜像（配置导出 / 导入）'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('button', {
              onClick: async () => {
                try {
                  const r = await getJson('/export-config');
                  if (!r || !r.ok || !r.bundle) throw new Error((r && r.reason) || '导出失败');
                  const text = JSON.stringify(r.bundle, null, 2);
                  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  const d = new Date();
                  const p = (n) => String(n).padStart(2, '0');
                  a.href = url;
                  a.download = `dsh-mikan-config-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 3000);
                  setNotice(`已导出配置：${(r.bundle.subscriptions || []).length} 个订阅、${Object.keys(r.bundle.mirrors || {}).length} 项镜像`);
                } catch (e) { setNotice('导出失败：' + e.message); }
              },
            }, '导出配置'),
            h('button', {
              onClick: () => {
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = '.json,application/json';
                input.onchange = async () => {
                  const f = input.files && input.files[0];
                  if (!f) return;
                  setBusy('settings');
                  try {
                    const text = await f.text();
                    let bundle;
                    try { bundle = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('不是合法的 JSON 文件'); }
                    const r = await postJson('/import-config', { bundle });
                    if (!r || !r.ok) throw new Error((r && r.reason) || '导入失败');
                    await load();
                    setNotice(`导入完成：新增订阅 ${r.subscriptions?.added || 0}、合并 ${r.subscriptions?.merged || 0}、应用镜像设置 ${r.mirrors?.applied || 0} 项`);
                  } catch (e) { setNotice('导入失败：' + e.message); } finally { setBusy(''); }
                };
                input.click();
              },
            }, '导入配置')),
          h('div', { style: { ...muted, marginTop: 6, lineHeight: 1.7 } },
            '导出 / 导入订阅信息（番剧、字幕组、已看进度、静默状态）与镜像信息（代理 + 各源镜像）；不包含密码与 Key。导入为合并：已有订阅保留、同一字幕组水位取较大值，镜像按文件覆盖（空 = 自动 / 直连）。与桌面端的配置文件互通。'),

          h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 18 } },
            h('button', { onClick: () => setDialog({ type: 'manual' }) }, '用户手册')),

          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 8px' } }, '压制器'),
          h('div', { style: { ...muted, marginBottom: 8, lineHeight: 1.7 } },
            state?.mkv?.ok
              ? `MKVToolNix ${state.mkv.version || '已就绪'}（${state.mkv.source === 'custom' ? '自定义路径' : state.mkv.source === 'path' ? '系统 PATH' : '常见安装位置'}）`
              : '未检测到 MKVToolNix。压制功能需要它，去 https://mkvtoolnix.download/ 安装。'),
          h('div', { style: row },
            h('span', { style: { width: 96, fontSize: 13 } }, 'mkvmerge'),
            h('input', {
              value: state?.mkvMergePath || '',
              onChange: (e) => setState((prev) => ({ ...(prev || {}), mkvMergePath: e.target.value })),
              placeholder: '如 C:\\Program Files\\MKVToolNix\\mkvmerge.exe，留空自动检测',
              style: { flex: 1, padding: '5px 8px' },
            })),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 8 } },
            h('button', {
              onClick: async () => {
                setBusy('settings');
                try {
                  await postJson('/config', { mkvMergePath: state?.mkvMergePath || '' });
                  const r = await getJson('/state?refresh=1');
                  setState(r);
                  setNotice(r.mkv?.ok ? '压制器可用' : '仍然检测不到 MKVToolNix');
                } catch (e) { setNotice('保存失败：' + e.message); } finally { setBusy(''); }
              },
            }, busy === 'settings' ? '保存中…' : '保存并检测')),

          h('div', { style: { ...muted, margin: '12px 0 8px', lineHeight: 1.7 } },
            state?.ffmpeg?.ok
              ? `ffmpeg ${state.ffmpeg.version || '已就绪'}（${state.ffmpeg.source === 'custom' ? '自定义路径' : state.ffmpeg.source === 'path' ? '系统 PATH' : '常见安装位置'}）—— 仅 MP4 封面需要`
              : '未检测到 ffmpeg。只有给 MP4 加封面时才需要，MKV 不需要。'),
          h('div', { style: row },
            h('span', { style: { width: 96, fontSize: 13 } }, 'ffmpeg'),
            h('input', {
              value: state?.ffmpegPath || '',
              onChange: (e) => setState((prev) => ({ ...(prev || {}), ffmpegPath: e.target.value })),
              placeholder: '如 C:\\ffmpeg\\bin\\ffmpeg.exe，留空自动检测',
              style: { flex: 1, padding: '5px 8px' },
            })),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 8 } },
            h('button', {
              onClick: async () => {
                setBusy('ffmpeg');
                try {
                  await postJson('/config', { ffmpegPath: state?.ffmpegPath || '' });
                  const ff = await getJson('/ffmpeg-status');
                  setState((prev) => ({ ...(prev || {}), ffmpeg: ff }));
                  setNotice(ff.ok ? `ffmpeg ${ff.version || ''} 已就绪` : '仍然检测不到 ffmpeg');
                } catch (e) { setNotice('保存失败：' + e.message); } finally { setBusy(''); }
              },
            }, busy === 'ffmpeg' ? '保存中…' : '保存并检测')),
        )) : null,

        dialog && dialog.type === 'proxy' ? h(Overlay, {          title: '代理连接', onClose: () => setDialog(null),
        }, h('div', null,
          h('div', { style: { marginBottom: 10, fontSize: 13 } },
            state?.mode === 'proxy'
              ? `当前：代理模式（端口 ${portOfProxy(state.proxy) || '?'}）`
              : '当前：直连模式'),
          h('div', { style: { ...muted, marginBottom: 12, lineHeight: 1.7 } },
            '代理用于访问墙外资源，只填端口即可（默认为本机）。留空则是直连模式。'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
            h('input', {
              value: proxyInput,
              onChange: (e) => setProxyInput(e.target.value),
              placeholder: '7890',
              style: { width: 120, padding: '6px 8px' },
            }),
            h('button', { onClick: saveProxy, disabled: Boolean(busy) }, busy === 'proxy' ? '保存中…' : '保存并检测'),
            h('button', { onClick: bridge, disabled: busy === 'bridge' }, busy === 'bridge' ? '桥接中…' : '自动桥接')),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            state?.mode === 'proxy' ? h('button', { onClick: disconnect, disabled: busy === 'disconnect' }, '断开代理') : null,
            h('button', { onClick: refreshEnv, disabled: Boolean(busy) }, busy === 'env' ? '检测中…' : '重新检测')),
          h('div', { style: { ...muted, marginTop: 10 } }, '自动桥接会扫描本地常见代理端口，找到即填上。'),
        )) : null,

        dialog && dialog.type === 'nyaa' ? h(Overlay, {
          title: 'Nyaa 连接', onClose: () => setDialog(null),
        }, h('div', null,
          h('div', { style: { marginBottom: 10, fontSize: 13 } },
            state?.nyaa
              ? `当前：可用${state.nyaaActive ? `（${String(state.nyaaActive).replace(/^https?:\/\//, '')}）` : ''}`
              : '当前：不可用'),
          h('div', { style: { ...muted, marginBottom: 12, lineHeight: 1.7 } },
            'Nyaa 官方主站在墙外，直连通常无法访问。有代理时优先连主站，否则优先用镜像。'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
            h('input', {
              value: nyaaBaseInput,
              onChange: (e) => setNyaaBaseInput(e.target.value),
              placeholder: '自定义镜像，如 https://nyaa.example',
              style: { flex: 1, minWidth: 240, padding: '6px 8px' },
            }),
            h('button', { onClick: saveNyaaBase, disabled: Boolean(busy) }, busy === 'nyaa' ? '保存中…' : '保存并检测'),
            h('button', { onClick: refreshEnv, disabled: Boolean(busy) }, busy === 'env' ? '检测中…' : '重新检测')),
          h('div', { style: muted }, '留空则使用官方 nyaa.si（需要代理）。'),
        )) : null,

        dialog && dialog.type === 'source-base' ? (() => {
          const id = dialog.source;
          const meta = srcSources.find((x) => x.id === id);
          const label = meta?.label || id;
          const st = (state?.sourceStatus || []).find((x) => x.id === id);
          const defaultBase = meta?.defaultBase || '';
          return h(Overlay, {
            title: `${label} 连接`, onClose: () => setDialog(null),
          }, h('div', null,
            h('div', { style: { marginBottom: 10, fontSize: 13 } },
              st ? (st.ok ? '当前：可用' : `当前：不可用${st.reason ? '（' + st.reason + '）' : ''}`) : '当前：未知'),
            h('div', { style: { ...muted, marginBottom: 12, lineHeight: 1.7 } },
              `默认地址：${defaultBase || '—'}。直连不通时可以在这里填一个可用的镜像地址；需要代理的源请先开代理。`),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
              h('input', {
                value: srcBaseInput,
                onChange: (e) => setSrcBaseInput(e.target.value),
                placeholder: '自定义镜像，如 https://mirror.example',
                style: { flex: 1, minWidth: 240, padding: '6px 8px' },
              }),
              h('button', { onClick: () => saveSourceBase(id), disabled: Boolean(busy) },
                busy === 'source-base' ? '保存中…' : '保存并检测'),
              h('button', { onClick: refreshSourceStatus, disabled: Boolean(busy) },
                busy === 'source-base' ? '检测中…' : '重新检测')),
            h('div', { style: muted }, '留空则使用默认地址。'),
          ));
        })() : null,

        dialog && dialog.type === 'bgm' ? h(Overlay, {
          title: 'Bangumi 连接', onClose: () => setDialog(null),
        }, h('div', null,
          h('div', { style: { marginBottom: 10, fontSize: 13 } },
            state?.bgm
              ? `当前：可用${state.bgmActive ? `（${String(state.bgmActive).replace(/^https?:\/\//, '')}）` : ''}`
              : '当前：不可用'),
          h('div', { style: { ...muted, marginBottom: 12, lineHeight: 1.7 } },
            'Bangumi 用于补全开播日期。官方 API 在大陆需要代理；如果你有国内可达的镜像，填在下面。'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
            h('input', {
              value: bgmBaseInput,
              onChange: (e) => setBgmBaseInput(e.target.value),
              placeholder: '自定义 API，留空自动选择',
              style: { flex: 1, minWidth: 240, padding: '6px 8px' },
            }),
            h('button', { onClick: saveBgmBase, disabled: Boolean(busy) }, busy === 'bgm' ? '保存中…' : '保存并检测'),
            h('button', { onClick: refreshEnv, disabled: Boolean(busy) }, busy === 'env' ? '检测中…' : '重新检测')),
          h('div', { style: muted }, '留空则使用官方 api.bgm.tv（需要代理）或内置目录镜像。'),
        )) : null,

        dialog && dialog.type === 'mikan' ? h(Overlay, {
          title: '蜜柑连接', onClose: () => setDialog(null),
        }, h('div', null,
          h('div', { style: { marginBottom: 10, fontSize: 13 } },
            state?.mikanOk
              ? `当前：可达 · ${String(state.mikan || '').replace(/^https?:\/\//, '')}（${state.mikanReason || ''}）`
              : '当前：不可达'),
          h('div', { style: { ...muted, marginBottom: 12, lineHeight: 1.7 } },
            '蜜柑的内置域名都在 Cloudflare 后面。部分运营商封锁 Cloudflare 节点时，插件会完全无法获取数据；此时只能通过代理，或在这里填一个可用的自定义镜像。'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
            h('input', {
              value: mikanBaseInput,
              onChange: (e) => setMikanBaseInput(e.target.value),
              placeholder: '自定义镜像，如 https://mirror.example',
              style: { flex: 1, minWidth: 240, padding: '6px 8px' },
            }),
            h('button', { onClick: saveMikanBase, disabled: Boolean(busy) }, busy === 'mikan' ? '保存中…' : '保存并检测'),
            h('button', { onClick: refreshEnv, disabled: Boolean(busy) }, busy === 'env' ? '检测中…' : '重新检测')),
          h('div', { style: muted }, '留空则使用内置域名自动探测（mikanime.tv / mikanani.me）。'),
        )) : null,

        dialog && dialog.type === 'downloader' ? (() => {
          const dl = state?.downloader || {};
          const typeLabel = dl.type === 'qbittorrent' ? 'qBittorrent' : 'BitComet';
          let currentPort = '';
          try { currentPort = new URL(dl.base || '').port; } catch { /* unknown */ }
          return h(Overlay, {
            title: '下载器', onClose: () => setDialog(null),
          }, h('div', null,
            h('div', { style: { marginBottom: 12, fontSize: 13 } },
              dl.ok ? `当前：${typeLabel} 已连接 · 端口 ${currentPort || '?????'}` : '当前：下载器 未连接'),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 } },
              h('button', { onClick: runScan, disabled: Boolean(busy) }, busy === 'scan' ? '检测中…' : '自动检测'),
              h('button', {
                onClick: () => switchTo('qbittorrent'),
                disabled: Boolean(busy) || dl.type === 'qbittorrent',
              }, '使用 qBittorrent'),
              h('button', {
                onClick: () => switchTo('bitcomet'),
                disabled: Boolean(busy) || dl.type === 'bitcomet',
              }, '使用 BitComet')),
            scanResult
              ? h('div', null,
                h('div', { style: { ...muted, marginBottom: 6 } }, '上次扫描结果：'),
                (scanResult.tried || []).map((t, i) => h('div', { key: i, style: row },
                  h('span', { style: { flex: 1, fontSize: 13 } },
                    `${t.type === 'qbittorrent' ? 'qBittorrent' : 'BitComet'} · 端口 ${t.port}`),
                  h('span', {
                    style: {
                      fontSize: 12,
                      color: t.ok ? 'var(--dsw-alias-success, #2f9e44)' : 'var(--dsw-alias-danger, #e03131)',
                    },
                  }, t.ok ? '✓ 已连接' : `✗ ${t.reason || '未连接'}`))))
              : h('div', { style: muted }, '点「自动检测」查看各端口的连接状态'),
            h('div', { style: { ...muted, marginTop: 12 } }, '切换会写入插件配置，并立即重新检测。'),
          ));
        })() : null,

        dialog && dialog.type === 'guide' ? h(Overlay, {
          title: '下载器连接指引', onClose: () => setDialog(null),
        }, h('div', null,
          h('div', { style: { ...muted, marginBottom: 12 } },
            '任选一个下载器开启 Web 接口，然后在插件配置里用 downloader 指定它。'),

          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6 } }, 'qBittorrent（端口默认 8080）'),
          h('ol', { style: { paddingLeft: 20, lineHeight: 1.9, fontSize: 13, margin: 0 } },
            h('li', null, '工具 → 选项 → Web UI'),
            h('li', null, '勾选「启用 Web 用户界面」'),
            h('li', null, '端口默认 8080，可改（记下实际值）'),
            h('li', null, '设置「用户名 / 密码」；只在本机使用可勾「对本地主机跳过身份验证」'),
            h('li', null, '点击「应用」保存')),

          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 6px' } }, 'BitComet（监听端口自定，例如 10816）'),
          h('ol', { style: { paddingLeft: 20, lineHeight: 1.9, fontSize: 13, margin: 0 } },
            h('li', null, '选项 → 远程访问'),
            h('li', null, '「监听端口」填固定值（不要用 0 或随机端口）'),
            h('li', null, '勾选「启用网页版远程访问」'),
            h('li', null, '不要勾「始终使用 HTTPS」'),
            h('li', null, '设置「用户名 / 密码」——插件会自动从 BitComet 配置文件读取'),
            h('li', null, '不要勾「执行远程访问操作时显示提示窗口」'),
            h('li', null, '点击「应用」保存')),

          h('div', { style: { ...muted, marginTop: 14, lineHeight: 1.8 } },
            '插件不会自己启动或关闭下载器，请保持它运行。',
            h('br'),
            '配置项：downloader 填 qbittorrent 或 bitcomet，并把对应的 base 字段填成上面的地址。'),

          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 } },
            h('button', { onClick: () => setDialog(null) }, '关闭'),
            h('button', {
              onClick: async () => {
                setBusy('scan');
                try {
                  const r = await postJson('/downloader-scan');
                  const label = r.type === 'qbittorrent' ? 'qBittorrent' : 'BitComet';
                  if (r.ok) {
                    setNotice(r.switched ? `已切换并连接 ${label}：端口 ${r.port}` : `已连接 ${label}：端口 ${r.port}`);
                  } else {
                    setNotice(r.reason);
                  }
                  await load();
                } catch (e) { setNotice('检测失败：' + e.message); } finally { setBusy(''); }
                setDialog(null);
              },
            }, busy === 'scan' ? '检测中…' : '自动检测'),
            h('button', {
              onClick: async () => {
                setBusy('probe');
                try { await load({ forceRefresh: true }); } finally { setBusy(''); setDialog(null); }
              },
            }, busy === 'probe' ? '检测中…' : '重新检测')))) : null,
      );
    }

    /* ---------------- conversation order (点单) ---------------- */

    function OrderEntry({ sessionId }) {
      const [count, setCount] = useState(0);
      useEffect(() => {
        let stopped = false;
        // Without a sessionId the server falls back to the active session, so
        // the badge still works when this slot provides no props.
        const url = sessionId ? '/order?sessionId=' + encodeURIComponent(sessionId) : '/order';
        const load = () => getJson(url)
          .then((r) => { if (!stopped) setCount((r.items || []).length); })
          .catch(() => {});
        load();
        const timer = setInterval(load, 8000);
        return () => { stopped = true; clearInterval(timer); };
      }, [sessionId]);
      if (!count) return null;
      return h('span', {
        title: '当前会话的番剧点单',
        style: { fontSize: 12, opacity: 0.75, padding: '0 6px', whiteSpace: 'nowrap' },
      }, `点单 ${count}`);
    }

    function OrderView({ sessionId }) {
      const [items, setItems] = useState([]);
      const [checked, setChecked] = useState({});
      const [busy, setBusy] = useState('');
      const [notice, setNotice] = useState('');

      const load = useCallback(async () => {
        if (!sessionId) return;
        try {
          const r = await getJson('/order?sessionId=' + encodeURIComponent(sessionId));
          setItems(r.items || []);
          setChecked({});
        } catch (e) {
          setNotice('加载失败：' + e.message);
        }
      }, [sessionId]);

      useEffect(() => { load(); }, [load]);

      const remove = async (hash) => {
        setBusy(hash);
        try {
          await postJson('/order/remove', { sessionId, hash });
          await load();
        } catch (e) {
          setNotice('移除失败：' + e.message);
        } finally {
          setBusy('');
        }
      };

      const toggle = (hash) => setChecked((c) => ({ ...c, [hash]: !c[hash] }));

      const confirm = async (onlyChecked) => {
        const hashes = onlyChecked ? Object.keys(checked).filter((k) => checked[k]) : [];
        if (onlyChecked && hashes.length === 0) {
          setNotice('没有勾选任何条目');
          return;
        }
        setBusy('confirm');
        try {
          const r = await postJson('/order/confirm', { sessionId, hashes });
          setNotice(r.ok
            ? `已提交 ${r.added} 个任务到下载器${r.removed ? `，点单移除 ${r.removed} 条` : ''}`
            : `提交失败：${r.reason || '下载器未就绪'}`);
          await load();
        } catch (e) {
          setNotice('提交失败：' + e.message);
        } finally {
          setBusy('');
        }
      };

      const clear = async () => {
        setBusy('clear');
        try {
          await postJson('/order/clear', { sessionId });
          setNotice('点单已清空');
          await load();
        } catch (e) {
          setNotice('清空失败：' + e.message);
        } finally {
          setBusy('');
        }
      };

      const checkedCount = Object.keys(checked).filter((k) => checked[k]).length;

      return h('div', { style: { padding: '16px 20px', overflow: 'auto', height: '100%' } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12 } },
          h('h3', { style: { margin: 0, fontSize: 16 } }, '番剧点单'),
          h('span', { style: muted }, `${items.length} 条`),
          h('span', { style: { flex: 1 } }),
          items.length > 0 ? h('button', { onClick: clear, disabled: Boolean(busy) }, '清空') : null,
          items.length > 0 ? h('button', {
            onClick: () => confirm(true),
            disabled: Boolean(busy) || checkedCount === 0,
          }, `确认选中（${checkedCount}）`) : null,
          items.length > 0 ? h('button', {
            onClick: () => confirm(false),
            disabled: Boolean(busy),
          }, `全部下载（${items.length}）`) : null),

        notice ? h('div', { style: { ...muted, marginBottom: 10 } }, notice) : null,

        items.length === 0
          ? h('div', { style: { ...muted, marginTop: 24 } },
            '这个对话还没有点单。在对话里让我把想下的集数加进点单，确认后在这里下载。')
          : items.map((it) => h('div', {
            key: it.hash,
            style: { ...row, gap: 10 },
          },
            h('input', {
              type: 'checkbox',
              checked: Boolean(checked[it.hash]),
              onChange: () => toggle(it.hash),
              style: { flex: '0 0 auto' },
            }),
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: { fontSize: 13, lineHeight: 1.35 } },
                h('span', {
                  style: {
                    fontSize: 11, padding: '1px 5px', borderRadius: 4, marginRight: 6, border,
                    color: SUB_COLOR[it.subtitle] || SUB_COLOR.multi,
                  },
                }, SUB_LABEL[it.subtitle] || '多'),
                it.title || it.hash.slice(0, 12)),
              h('div', { style: muted }, [it.episode ? `第 ${it.episode} 集` : '', it.size || ''].filter(Boolean).join(' · ') || it.hash.slice(0, 8))),
            h('button', { onClick: () => remove(it.hash), disabled: Boolean(busy) }, '移除'))));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'mikan', order: 60, label: '追番助手',
        }, (owner = {}) => h(MikanIcon, { size: owner.size })));
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'mikan',
        }, () => h(SchedulePage)));
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'mikan-order',
          order: 30,
          label: '番剧下载点单',
        }, (props) => h(OrderView, props || {})));
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'mikan-order-entry',
          order: 30,
        }, (props) => h(OrderEntry, props || {})));
      },
    };
  },
});
