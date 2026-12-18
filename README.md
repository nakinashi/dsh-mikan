# dsh-mikan · 追番助手

DeepSeek Harness 的**追番与媒体库插件**：浏览新番、按字幕组订阅、在多个搜索源里检索资源、确认后下载，再把下载好的文件整理进本地媒体库。

- 侧边栏「追番助手」页：七列周历 + 三级浏览 + 更新提醒
- 统一搜索：蜜柑 / nyaa / Anime Garden / Bangumi Moe / 动漫花园 / ACG.RIP / AniBT 一个面板，切源即切换筛选项，只列当前可用的源
- 点单：搜到的资源先进会话点单，你确认后才真正下载
- 媒体库：部署「下载中转站」，按 `【YYYY.M】番名/Season N` 自动归类
- 本地索引：季表与名称库离线可用，查番不再逐次联网

## 安装

```bash
dsh plugin --profile web add dsh-mikan
```

或在 DSH 插件页点「添加插件」，输入 `dsh-mikan`。

安装后重启 DSH，侧边栏出现「追番助手」。

## 主要功能

### 追番

1. **当季浏览 / 往季浏览**：选番 → 选字幕组 → 订阅
2. 订阅只跟指定字幕组，该组出新集才提醒
3. 周历卡片显示 `字幕组 已到 X / 全番 Y`
4. 「检查更新」手动查一次；后台每 30 分钟自动查
5. **静默关注**：不占周历，仍接收更新；列表可折叠，「管理」弹窗里能批量取消，也可按季度由新到老查看

### 搜索

一个「资源搜索」面板，**源可切换，筛选项随源变化，只列当前可用的源**（按探测结果，不是按代理/直连）：

| 源 | 说明 | 筛选 | 直连 |
|---|---|---|---|
| 蜜柑 | 中文名，自动纠正生僻译名，标注合集 / 整季 / 单集 | 类型 / 字幕 / 字幕组 | 通常可以 |
| nyaa | 输入中文会自动转换；结果带做种数 | 分类 / 字幕组 | 需代理 |
| Anime Garden | 聚合 dmhy + bangumi.moe 的 API，只做番剧（不含音乐/日剧/游戏/特摄） | 类型 / 发布者 / 字幕组 / 子源 / 预设 | 可以 |
| Bangumi Moe | JSON 搜索，带做种数与分类 | 字幕组 | 需代理 |
| 动漫花园 | HTML 列表 | 字幕组 | 需代理 |
| ACG.RIP | HTML 列表；点单时按需从 .torrent 算 hash | 字幕组 | 需代理 |
| AniBT | Torznab 接口，带 infohash / 大小 / 分类 | 分类 / 字幕组 | 可以 |

- 结果统一成同一种形状（标题 / hash / magnet / 大小 / 日期 / 发布者 / 做种…），都能直接加入点单
- **按字幕组搜**：每个源都支持 `fansub`；没有结构化字段的源在本地按标题或发布者匹配
- 状态气泡显示每个源的可用性；点气泡打开镜像设置（`<id>Base`），可填自定义镜像并检测

### 点单

搜到的资源先加入**当前会话的点单**，在会话顶部的「番剧下载点单」里逐条确认，确认后才交给下载器。

### 媒体库

1. 在对话里说「部署媒体库」：可以指定一个专门目录（如 `D:\Anime`），不指定则用当前会话的工作区
   - DSH 的默认工作区或配置目录不能当媒体库
   - 会创建「下载中转站」并接管下载路径
   - 这个文件夹**不要删除或重命名**
2. 下载完成后说「整理」：
   - 按 `【YYYY.M】番名` 归类，`【YYYY.M】` 取第一季播出季度（电影取上映年月）
   - 多季放 `Season 2`、`Season 3`；OVA / Movie / 特典各自成目录
   - 默认只演练，确认后才真正搬运
3. **压制器**，分两块：
   - **字幕压制**（需要 [MKVToolNix](https://mkvtoolnix.download/)）：把外挂字幕嵌成软字幕，不重编码（900MB 一集约 5 秒）；扫描「下载中转站」，按「文件名 → 番名+集数」自动配对，简繁双语都嵌入、简体设为默认；解析不出番名或集数的条目留给用户手动配对；自动分批（每批 10 个），压制期间不阻塞页面；输出到 `下载中转站\压制后\番名\`，不覆盖原文件
   - **封面压制**：只换封面图片。mkv 直接改附件（约 0.5 秒）；mp4 用 [ffmpeg](https://ffmpeg.org/) 重新封装（只 copy 不重编码，约 7 秒，需另装 ffmpeg，没装时 mp4 不出现在列表里）。扫描中转站的视频，按目录分组可折叠、支持整组勾选和文件名过滤；封面可用内置文件选择器直接浏览目录挑选
4. **B站缓存转换**（需要 [ffmpeg](https://ffmpeg.org/)）：B站客户端把一路视频和一路音频分开存成 `video.m4s` / `audio.m4s` 分片，多数播放器打不开。在设置里填上缓存目录，点「扫描B站缓存」自动配出音视频对，勾选后合回标准 MP4（只 copy 不重编码，一集几秒），输出到 `下载中转站\压制后\`（和字幕压制共用）。桌面客户端的文件名以占位字节开头，会自动剥掉；标题优先取缓存里的 `videoInfo.json` / `entry.json`，没有才用目录名

## 对话工具

| 工具 | 用途 |
|---|---|
| `mikan_browse` | 三级浏览：季度 → 番剧 → 字幕组作品 |
| `mikan_search` | 蜜柑关键词检索 |
| `nyaa_search` | nyaa 检索（中/日/英均可，自动转罗马音；可带 hash） |
| `mikan_resolve_names` | 中 / 日 / 英 / 别名互查 |
| `mikan_mkv` | 压制器：软字幕嵌入、封面（mkv 附件 / mp4 ffmpeg）、中文字幕设默认 |
| `mikan_bili` | B站缓存：m4s 音视频对合回 MP4（scan / convert） |
| `source_search` | 统一搜索源（0.4.0）：`action=list` 列源，`action=search` 按源搜索；目前注册 mikan / nyaa / animesgarden / bangumimoe / dmhy / acgrip / anibt，日常搜索走这个 |
| `mikan_ops` | 运维：`config` / `catalog` / `names` / `deploy` / `organize` / `align` |
| `mikan_order` | 加入会话点单 |
| `mikan_download` | 按 hash 直接下载 |
| `mikan_subscribe` / `mikan_unsubscribe` | 订阅管理 |
| `mikan_check_updates` | 手动检查更新 |
| `mikan_status` | 环境状态 |

`mikan_ops` 的几个子动作：

| action | 用途 |
|---|---|
| `config` | 读写配置（下载器、代理、镜像、保存路径、检查间隔、命名偏好、mkvmerge 路径） |
| `catalog` | 本地季表索引：查看状态或构建 |
| `names` | 离线名称库（中/日/英/罗马音/别名）：查看状态或重建 |
| `deploy` / `organize` | 部署媒体库 / 整理文件 |
| `align` | 扫描媒体库并与订阅对比；`root` 支持逗号分隔多个目录 |

## 配置

界面里点「设置」即可改，也可以写在 profile 的 `cordis.patch.yml`：

```yaml
- id: dsh-mikan
  config:
    downloader: 'qbittorrent'
    qbittorrentBase: 'http://127.0.0.1:8080'
    savePath: 'D:\Anime\下载中转站'
    proxy: 'http://127.0.0.1:7890'
    checkIntervalMinutes: 30
    namePreference: 'cn'
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `downloader` | `bitcomet` | `bitcomet` 或 `qbittorrent` |
| `bitcometBase` | `http://127.0.0.1:10816` | BitComet WebUI 地址 |
| `qbittorrentBase` | `http://127.0.0.1:8080` | qBittorrent WebUI 地址 |
| `qbittorrentUser` / `qbittorrentPassword` | 空 | qB 凭据；localhost 免认证时可留空 |
| `mikanBase` | 空 | 自定义蜜柑镜像 |
| `bgmBase` | 空 | 自定义 Bangumi API |
| `nyaaBase` | 空 | 自定义 nyaa 镜像 |
| `animesgardenBase` | 空 | 自定义 Anime Garden 镜像 |
| `bangumimoeBase` | 空 | 自定义 Bangumi Moe 镜像 |
| `dmhyBase` | 空 | 自定义动漫花园镜像 |
| `acgripBase` | 空 | 自定义 ACG.RIP 镜像 |
| `anibtBase` | 空 | 自定义 AniBT 镜像 |
| `savePath` | 空（必填） | 下载保存目录 |
| `proxy` | 空 | 本地代理地址 |
| `checkIntervalMinutes` | 30 | 后台检查间隔 |
| `namePreference` | `cn` | 整理时文件夹名的语言：`cn` / `jp` / `en` / `romaji` |

BitComet 的用户名密码会从 `%APPDATA%\BitComet\BitComet.xml` 自动读取。

## 下载器

| 下载器 | 配置 |
|---|---|
| **BitComet** | 选项 → 远程访问 → 开启网页版访问，端口固定值 |
| **qBittorrent** | 工具 → 选项 → Web UI → 启用 Web 用户界面 |

「自动检测」会依次尝试两种下载器，找到即自动切换。插件不会自己启动或关闭下载器。

## 数据源

- **蜜柑**：自动探测墙内 `mikanime.tv` 与墙外 `mikanani.me`，按网络情况切换
- **nyaa**：官方 `nyaa.si`，需要代理
- **Anime Garden**：`api.animes.garden`，聚合 dmhy + bangumi.moe，直连可用
- **Bangumi Moe**：`bangumi.moe` JSON API，需要代理
- **动漫花园 dmhy**：`share.dmhy.org` HTML 列表，需要代理
- **ACG.RIP**：`acg.rip` HTML 列表，需要代理
- **AniBT**：`anibt.net` Torznab 接口，直连可用
- 新源都可用 `<id>Base` 配置改镜像；直连/代理由环境探测（`env.mode`）决定
- **Bangumi**：开播日与名称转换；有代理走官方 API，直连走社区镜像目录
- **bangumi-data**：离线名称库（约 2.4 万条，可重建）
- **本地季表**：44 季约 4000 部番的 id 索引
- **繁简归一**：字幕组的繁体标题与简体库名可以正确匹配

## 已知限制

- 老番（如 2007 年以前）在蜜柑可能没有条目，拿不到番剧 id
- nyaa 只认日文名，中文名直接搜通常没有结果
- 罗马音命名依赖第三方转写，目前退回英文名
- 部分运营商封锁 Cloudflare 时，蜜柑会不可达，此时只能走代理或填镜像
- 下载器接口返回值不可靠，一律以任务列表复核

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)（含历史版本与 0.4.0-beta 的记录）。

## License
MIT
