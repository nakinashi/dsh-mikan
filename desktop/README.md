# 追番助手（dsh-mikan 桌面端）

「追番助手」是独立的 Electron 桌面端（0.4.2 起内置自备 API Key 的 Agent、内置 aria2c 下载器和悬浮窗；0.4.3 做悬浮窗/优雅退出/手册等打磨；0.4.4 做无边框窗口/主题背景/更新缓存等体验打磨（beta.2 修复主题卡片/文字对比度并新增「获取预发布版本」入口））。逻辑复用仓库根目录的 `core/`（`core/service.js` 的 `createService`），桌面端负责窗口、IPC 和自己的界面。

## 开发运行

```bash
cd desktop
npm install
npm start
```

## 现状（0.4.4-beta.2）

- **悬浮窗**（mikan 图标占位）：悬停展开漫画对话框（底栏：内置下载 / 消息 / 对话），单击固定、双击打开主窗口；新消息自动弹出；任务进度、下载完成 / 订阅更新 / 应用更新消息与迷你 Agent 对话都在这里。右键「隐藏悬浮窗」、设置页开关；多显示器 / 不同 DPI 下自动选气泡方向与尾巴，拖拽位置持久化

- **无边框主窗口 + 外观自定义（0.4.4）**：自绘标题栏（拖动 / 双击最大化 / 最小化 / 最大化还原 / 关闭进托盘）；设置 → 外观可切换默认深色 / 午夜蓝 / 樱粉 / 薄荷 / 羊皮纸 + 自定义主色；可选背景图片（png / jpg / webp / gif / bmp）、填充方式、模糊、遮罩、卡片不透明度，`ui-prefs.json` 持久化，悬浮窗气泡共用主题主色

- **更新与 Agent 体验（0.4.4）**：设置 → 应用更新 显示缓存占用 + 「清理更新缓存」（下载中 / 待安装时保护，安装后重启自动清旧缓存）+ 可选「静默安装并自动重启」（默认关）+ 「获取预发布版本」手动检查/安装最新 beta（不影响正式自动更新通道）；Agent 页和悬浮窗对话在未配置模型时显示引导 +「去模型设置」

- **内置 aria2c 下载器**（「点单下载」页可切「任务点单 / 下载」子页签；下载页显示进度 / 速度 / 暂停 / 继续 / 打开目录 / 移除；错误码中文化；退出前优雅保存 aria2.session）；设置里可切换内置 aria2c / BitComet / qBittorrent

九个页面（含自备 API Key 的 Agent）：

- **追番**：订阅以 7 列**周表**（周一~周日）展示，点卡片进番剧弹层；「静默」的订阅收在下方列表（可恢复 / 取消订阅）；「当季浏览 / 往季浏览」打开**弹层窗口**，面包屑逐级下钻：季度 → 番剧 → 字幕组作品（「返回上一级」/点面包屑可回退），在弹层里订阅、查看作品、直接下载或按语言批量下载；「检查更新」看新集，一键标为已读（我知道了）
- **搜索**：7 个源（蜜柑 / nyaa / Anime Garden / Bangumi Moe / dmhy / ACG.RIP / AniBT）动态筛选项；点「搜索」后结果在**弹层窗口**里显示（可「显示更多」/「显示全部」），每条可「复制磁链」「加入点单」；nyaa 可选取 hash
- **点单**：桌面端点单列表，「确认下载」才交给下载器（BitComet / qBittorrent），可逐条移除 / 清空
- **媒体库**：可保存多个媒体库目录（添加到列表 / 移除 / 选择当前库）→ 部署 / 整理（演练）/ 整理（真正移动）作用于选中的库（没保存库时用输入框里的路径）；「与订阅对齐」会扫描所有已保存的媒体库 + 额外填的目录；还有季表索引 / 名称库的状态与重建（运维）
- **字幕压制**：扫描中转站 → 自动配对（文件名 / 番名 + 集数）；未匹配的视频和未用字幕可在「手动配对」里自己组合 → 批量压制（每批 10 个）→ `压制后\<番名>\<视频名>.mkv`
- **封面压制**：选封面 → 扫描 MKV / MP4 → MKV 原地改附件，MP4/M4V 用 ffmpeg 重新封装并原子替换（每批 20 个）
- **B 站缓存**：填缓存目录 → 扫描 m4s 音视频对 → 合回 MP4（每批 20 个）
- **设置**：下载器（BitComet / qBittorrent 地址与账号、下载目录）、代理与各源镜像、检查间隔、命名语言、mkvmerge / ffmpeg 路径；可检测下载器；「工具路径」里可「检查工具更新」并在线更新内置 FFmpeg（gyan.dev essentials）/ MKVToolNix（官方 Windows 便携包）：查最新版 → 下载 → SHA-256 校验 → 7za 解压 → 替换 `resources\bin`（7za.exe 只带 win/x64 一份，随 `resources\bin` 分发；构建时从 devDependency `7zip-bin` 取）

状态显示：**追番 / 搜索** 页顶部显示连接模式（直连 / 代理）、下载器状态、各源连接状态（7 个搜索源 ✓/✗，悬浮看失败原因，可「刷新状态」）；**字幕压制 / 封面压制 / B 站缓存** 顶部显示内置 MKVToolNix、ffmpeg 的状态。

工具与内置：`resources/bin/`（ffmpeg 9.1 essentials、mkvmerge / mkvpropedit v98.0、aria2c 1.37.0），检测顺序「设置路径 → 内置 → PATH → 常见位置」；二进制不进 git，许可证在 `resources/licenses/`。

后台与自动更新：按 `checkIntervalMinutes`（最少 5 分钟）后台定时检查订阅；关闭窗口隐藏到系统托盘（托盘菜单：打开 / 检查订阅更新 / 检查应用更新 / 退出），有更新发系统通知；「设置 → 应用更新」支持 electron-updater 自动更新（仅 NSIS 安装版，依赖 GitHub Release 的 latest.yml；更新包缓存在 `%LOCALAPPDATA%\dsh-mikan-desktop-updater`，只保留当前一份 installer.exe）。

数据目录：Electron `userData\data`（`config.json` 里存配置，和 DSH 插件的数据互不干扰）

## 打包

```bash
cd desktop
npm install
npm run dist
```

`npm run dist` 先运行 `scripts/prepare-build.mjs`，把桌面壳 + 共享核心（core/ lib/）+ 图标 + 内置工具 + 许可证复制到 `.build-stage/`，再交给 electron-builder 构建。产物在 `desktop/dist/`：

- `dsh-mikan-desktop-setup-<version>.exe`：NSIS 安装包（x64，可选安装目录、桌面/开始菜单快捷方式；安装完叫「追番助手」）
- `dsh-mikan-desktop-<version>-portable.zip`：免安装压缩包，解压后运行 `追番助手.exe` 即可（内置 ffmpeg / mkvmerge / mkvpropedit，不需要装 Node 或其它运行库）
- `win-unpacked/`：未压缩的免安装目录（调试用；可执行文件 `追番助手.exe`）

## 以后

- 封面压制 / B 站缓存转换（`core/` 已有，界面还没接）
- 代码签名（当前未签名，SmartScreen 可能会提示）

- 自动更新：构建时还会生成 `latest.yml` 与 `.blockmap`；发布 GitHub Release 时要把安装包、`latest.yml`、`.blockmap` 一起上传。`latest.yml` 里的文件名是 `dsh-mikan-desktop-setup-<version>.exe`（与上面的产物一致）；只有 NSIS 安装版支持自动更新，免装 zip 需手动换新包。
