# 内置工具（不进 git）

这个目录放桌面端内置的二进制（`*.exe` 已加入 `.gitignore`，因为超过 GitHub 单文件 100MB 限制）：

| 文件 | 来源 | 版本 |
|---|---|---|
| `ffmpeg.exe` | FFmpeg essentials build — https://www.gyan.dev/ffmpeg/builds/ （`ffmpeg-release-essentials.zip`） | 9.1 |
| `mkvmerge.exe` | MKVToolNix 64-bit 安装包 — https://mkvtoolnix.download/downloads.html | v98.0 |
| `mkvpropedit.exe` | 同上（与 mkvmerge 同目录） | v98.0 |

放到 `desktop/resources/bin/` 即可。桌面端检测顺序：**设置里手填的路径 → 内置（bundled）→ PATH → 常见安装位置**。

打包后这些文件位于 `<app>/resources/bin/`（electron-builder 的 `extraResources` 会把 `resources/*` 拷到 `resources/`）。没有内置文件时回退到系统 PATH / 常见位置，所以插件端和未内置的桌面端不受影响。

许可证文本见 `../licenses/`（FFmpeg 的 LICENSE、MKVToolNix 的 LGPL / MIT / GPL-2.0 等）。
