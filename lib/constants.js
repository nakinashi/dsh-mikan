/**
 * Shared constants for the dsh-mikan plugin.
 */

export const MIKAN_INSIDE = 'https://mikanime.tv';
export const MIKAN_OUTSIDE = 'https://mikanani.me';
export const BGM_API = 'https://api.bgm.tv';
/** nyaa official site; mirrors are user-supplied until a directory exists. */
export const NYAA_OFFICIAL = 'https://nyaa.si';
export const ANILIST_API = 'https://graphql.anilist.co';

/** Common local proxy ports, tried by the auto-bridge when the user's port fails. */
export const COMMON_PROXY_PORTS = [7890, 7891, 7897, 1080, 1081, 1086, 10808, 10809, 20171, 2080, 33210];

/** Day-of-week group ids used by Mikan's season cover flow. */
export const DOW_LABELS = {
  0: '周日',
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '剧场版',
  8: 'OVA',
};

/** Default plugin configuration. */
export const DEFAULT_CONFIG = {
  /** Downloader backend: 'bitcomet' or 'qbittorrent'. */
  downloader: 'bitcomet',
  /** Empty string = direct connection. */
  proxy: '',
  /** BitComet WebUI base URL. */
  bitcometBase: 'http://127.0.0.1:10816',
  /** BitComet WebUI credentials; read from BitComet.xml when empty. */
  bitcometUser: '',
  bitcometPassword: '',
  /** qBittorrent WebUI. */
  qbittorrentBase: 'http://127.0.0.1:8080',
  qbittorrentUser: '',
  qbittorrentPassword: '',
  /** Optional custom Mikan mirror; empty means auto-detect between built-ins. */
  mikanBase: '',
  /** Optional custom bgm.tv API base; empty means the official api.bgm.tv. */
  bgmBase: '',
  /** Optional nyaa mirror; empty means the official nyaa.si. */
  nyaaBase: '',
  /** Download directory inside the downloader; must be set before downloading. */
  savePath: '',
  /** Minutes between automatic update checks. */
  checkIntervalMinutes: 30,
  /**
   * Language used for the folder name after 【YYYY.M】 when organising a
   * library: 'cn' (Bangumi's Chinese title), 'jp', 'en', or 'romaji'.
   */
  namePreference: 'cn',
  /** Season used when a subscription omits one. */
  defaultSeason: '',
  /**
   * Absolute path to mkvmerge.exe when MKVToolNix is installed somewhere the
   * automatic probe cannot see. Empty means auto-detect (PATH + common paths).
   */
  mkvMergePath: '',
  ffmpegPath: '',
  /**
   * B 站客户端缓存根目录（里面是 <avid>/<cid>/video.m4s + audio.m4s）。
   * 用来把音视频分离的 m4s 合回 MP4；空表示未设置。
   */
  biliCachePath: '',
  /**
   * 桌面端保存的多个媒体库目录（数组）。对齐时全部扫描；部署 / 整理作用于当前选中的一个。
   */
  libraries: [],
};
