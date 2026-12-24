# 第三方组件许可与源码声明

追番助手（dsh-mikan 桌面端）随 `resources/bin` 分发了以下第三方可执行文件。

## FFmpeg 9.1 essentials（gyan.dev 构建）

- 文件：`../bin/ffmpeg.exe`
- 版本：`9.1-essentials_build-www.gyan.dev`（64 位 static）
- 许可：GNU General Public License v3.0（GPLv3）——全文见 `ffmpeg-LICENSE.txt`
- 版权：Copyright (c) 2000-2026 the FFmpeg developers
- 构建信息与链接的第三方库版本：见 `ffmpeg-README.txt`（gyan.dev 原样附带）
- 对应源码：FFmpeg 提交 `74e4393595`（https://github.com/FFmpeg/FFmpeg/commit/74e4393595 ；源码获取 https://ffmpeg.org/download.html#get-sources ）
- 该二进制是 gyan.dev（https://www.gyan.dev/ffmpeg/builds/ ）发布的未修改构建，官方页面标注 "All builds are 64-bit, static and licensed as GPLv3"。

## MKVToolNix v98.0（mkvmerge + mkvpropedit）

- 文件：`../bin/mkvmerge.exe`、`../bin/mkvpropedit.exe`
- 版本：MKVToolNix v98.0（'Chonks'）64-bit
- 许可：GNU General Public License v2（GPLv2）——全文见 `mkvtoolnix/COPYING`；项目 README 声明 "This code comes under the GPL v2"
- 版权：Copyright (c) Moritz Bunkus 及贡献者（https://mkvtoolnix.download/ ）
- 对应源码：https://mkvtoolnix.download/sources/mkvtoolnix-98.0.tar.xz （源码说明页 https://mkvtoolnix.download/source.html ）
- 第三方组件和许可：`mkvtoolnix/README.md` 第 6 节有完整清单，对应文本在 `mkvtoolnix/` 下 —— libEBML / libMatroska / librmff 等 LGPL-2.1+、nlohmann-json MIT、pugixml MIT、utf8-cpp Boost-1.0、fmt BSD、Oxygen icons LGPL-3.0 / CC-BY-3.0 等。

## 7-Zip（7za.exe）

- 文件：`resources/bin/7za.exe`
- 用途：仅在应用内更新内置工具时解压下载包，不参与视频/字幕处理
- 版本：7-Zip 21.07（7zip-bin 5.2.0 内置）
- 许可：GNU LGPL（含部分代码的 unRAR license restriction）——全文见 `7zip-LICENSE.txt`（https://www.7-zip.org/license.txt ）
- 版权：Copyright (c) 1999-2025 Igor Pavlov（https://www.7-zip.org/ ）

## aria2（aria2c.exe）

- 文件：`../bin/aria2c.exe`
- 版本：aria2 1.37.0（官方 Windows 64-bit build 1）
- 许可：GNU General Public License v2 or later（GPLv2+）——全文见 `aria2-COPYING.txt`；OpenSSL 例外见 `aria2-LICENSE.OpenSSL.txt`
- 版权：Copyright (c) 2006, 2019 Tatsuhiro Tsujikawa 及贡献者（https://github.com/aria2/aria2 ）
- 对应源码：https://github.com/aria2/aria2/releases/tag/release-1.37.0 （源码获取 https://github.com/aria2/aria2 ）
- 用途：内置 BT / 磁力下载引擎（仅桌面端，通过本机 127.0.0.1 RPC 由应用控制）

## 应用本体

dsh-mikan 及追番助手的代码以 MIT 许可发布（见仓库根目录 `LICENSE`）。

如需上述 GPL 组件的源码，可通过上面的地址获取。
