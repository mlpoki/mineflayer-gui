# Mineflayer GUI 控制面板

面向 Minecraft Java 版的中文 Windows 桌面工具。连接服务器、查看 Bot 的实时画面和背包，并用脚本与定时计划执行常用操作。

![日间模式主页，展示默认 Bot 名、连接操作、日志和左侧底部的设置入口](docs/screenshots/home.png)

## 下载与使用

1. 在 [GitHub Releases](../../releases) 获取 Windows x64 便携包。将 ZIP 完整解压到独立文件夹，运行其中的 `Mineflayer GUI 控制面板.exe`。从 `v0.1.2` 起，exe 位于解压目录根部。请保留 exe 同目录的文件和文件夹，无需另外安装 Node.js。
2. 在主页输入服务器地址和 Bot 用户名。默认用户名为 `Bot`。
3. 从左侧底部进入「设置」，选择离线或 Microsoft 认证，以及「自动检测」或内核支持的 Minecraft 版本，再回到主页点击「启动 Bot」。Microsoft 登录链接和验证码会显示在日志区。

便携包将设置、脚本、背景图片、Microsoft 登录缓存和死亡记录存放在 exe 同目录的 `user-data` 中。备份或迁移前请关闭程序，并妥善保管该目录。

## 版本与服务器兼容性

- **连接服务器**：设置中的版本列表以当前 Mineflayer 内核为准，列出的最高版本是 `26.1`。如果自动检测选错版本，请手动选择列表中服务器也接受的版本。只接受 `26.2` 或 `26.3` 的服务器暂不能直连；允许 `26.1` 客户端的多版本服务器可以尝试选择 `26.1`。
- **观看画面**：支持 `26.1` 的模型与贴图，包括 `Y < 0` 的地形。部分版本会使用同系列的画面资源，例如 `1.21.11` 使用 `1.21.4` 的模型与贴图，个别新增方块可能无法正确显示。Viewer 不加载服务器下发的自定义资源包。
- **模组服务器**：如果服务端强制要求安装 Fabric、Fabric API 或其他客户端模组，仅选择匹配版本也无法直接进入。

## 实时画面与日志

Bot 上线后可按需打开「观看画面」，按 `~` 切换操作模式，控制移动、视角和物品。也可以单独打开「数据信息」查看生命、饥饿、饱和度和经验等级。

底部控制台可跟随日志、发送聊天和执行服务器命令。连接日志显示登录阶段，自动重连的间隔和次数可以调整。死亡记录独立保存，击杀者信息取决于服务器提供的数据。设置中还可接入 OpenAI 兼容接口，通过触发词或 `@机器人名` 触发回复。

## 外观与设置

可在全局切换日间和夜间模式。导入 PNG、JPEG 或 WebP 后，背景会应用到主页、脚本、定时启动和设置页。可以调整界面不透明度、背景遮罩和模糊程度。

![夜间模式设置页，展示主题切换、自定义背景预览和连接选项](docs/screenshots/appearance.png)

## 脚本与定时启动

脚本编辑器支持移动、交互、聊天和等待等指令，可选择循环并设置自动保存间隔。下图的「上线问候」会等待 2 秒、发送聊天消息，再等待 40 个游戏刻。

![脚本列表与编辑器，展示包含等待和聊天指令的上线问候脚本](docs/screenshots/scripts.png)

可以分别启用各个时间点，并为 Bot 上线后关联一个脚本。定时启动仅在程序运行时生效，可配合 Windows 开机自启。

![定时启动页面，展示两个时间点及其关联脚本](docs/screenshots/schedule.png)

## 从源码运行

需要 Windows x64、Git 和 Node.js 22 LTS（22.12 或以上的 22.x 版本）。请在仓库根目录运行以下命令。

```powershell
npm install
cd examples/gui-control-panel
$env:PUPPETEER_SKIP_DOWNLOAD = 'true'
npm install
npm run dev
```

在 `examples/gui-control-panel` 中运行 `npm test` 执行回归测试，运行 `npm run build` 生成生产构建。`npm run pack:win` 生成 `release/win-unpacked`，并会清理原 `release` 目录。请先备份其中的 `user-data`。

为支持 Minecraft 26.1 的观看画面，GUI 使用包含[上游渲染修复](https://github.com/PrismarineJS/prismarine-viewer/pull/484)的固定 Git 提交。首次安装 GUI 依赖会生成 Viewer 的贴图和浏览器资源，耗时较长。Windows 便携包已包含这些资源。

GUI 使用 Electron、React、TypeScript 和 Vite，当前内置 mineflayer 4.39.0。仓库根目录是内核源码，桌面应用位于 `examples/gui-control-panel`。

## 第三方许可

本仓库公开项目源码。根目录的 [LICENSE](LICENSE) 保留上游 mineflayer 的 MIT 许可，GUI 自有代码保留所有权利。

This product includes code from [mineflayer](https://github.com/PrismarineJS/mineflayer),
originally copyright (c) 2015 Andrew Kelley,
distributed under the [MIT License](https://github.com/PrismarineJS/mineflayer/blob/4.39.0/LICENSE).

This product includes code from [prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer),
originally copyright (c) 2020 PrismarineJS,
distributed under the [MIT License](https://github.com/PrismarineJS/prismarine-viewer/blob/8a3ce60b40f1ff7a26422a8f8904fbedbe808688/LICENSE).
