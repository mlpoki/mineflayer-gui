# Mineflayer GUI v0.1.1

这是 Mineflayer GUI 控制面板的首个版本，提供 Windows x64 便携包。可通过图形界面连接 Minecraft Java 版服务器、观看 Bot 画面、管理背包和运行定时脚本。

## 本版内容

- 内置 mineflayer 4.39.0 和 Electron 45.2.3。连接服务器支持自动检测服务端版本，也可以从版本列表中手动选择。
- 支持按需观看画面、独立查看 Bot 状态、背包操作、自动重连、脚本自动保存、定时启动和开机自启。
- 支持 OpenAI 兼容接口的LLM功能（可能不稳定）以及独立保存的死亡记录。死亡原因和击杀者的识别取决于服务器数据。

## 下载

下载 `Mineflayer-GUI-v0.1.1-windows-x64.zip` 并完整解压。打开 `win-unpacked` 中的 `Mineflayer GUI 控制面板.exe` 即可使用，无需安装 Node.js。

从旧版迁移时，可在关闭程序后备份旧 exe 同目录的 `user-data`，再将该目录放到新版 exe 同目录，以沿用设置、脚本和登录缓存。
