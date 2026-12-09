# Cursor Studio

Cursor Studio 是一款 Windows 11 x64 鼠标指针皮肤管理工具。Electron 承载本地 Web 界面，Windows 后端负责皮肤库、指针预览和系统应用。

- 在同一个窗口导入 ZIP 皮肤包或文件夹。
- 预览静态 CUR 和动态 ANI，悬停预览可选 1、3、6 或 9 格。
- 单独替换某个角色的指针，或恢复它在这套皮肤里的原始映射。
- 调整指针大小、应用到 Windows，并可撤销上次应用。
- 从托盘打开软件或随机换肤，设置切换间隔和 Windows 登录自启。
- 安装版和便携版可各自检查、下载并校验 GitHub Release 更新。

## 构建

在 Windows 11 x64 上，使用 Node.js 22.12 或更新的兼容版本以及 PowerShell 7.4 或更新版本，从仓库根目录运行。

```powershell
npm ci
./packaging/Build-Trial.ps1 -OutputDirectory ./dist/desktop
```

便携版 ZIP 和当前用户 Setup 安装包会生成在输出目录。默认构建的 Setup 未签名。

## 使用

便携版请完整解压 ZIP，再打开 `CursorStudio-Portable` 文件夹里的 `CursorStudio.exe`。安装版运行 Setup 后从开始菜单打开。

点「导入皮肤」选择 ZIP 或文件夹，确认角色映射后保存。打开皮肤可以预览，点「应用到 Windows」使映射和指针大小生效。

导入的皮肤保存在本机的 `%LOCALAPPDATA%\CursorStudio\library`。

### 随机换肤

在「设置」中启用定时随机换肤并选择间隔。功能需要至少两套含有效指针的皮肤，下一套会避开当前已应用的皮肤。导入或编辑期间会延后切换。关闭窗口后软件继续在托盘运行。

### 发布更新

在配置的仓库 `ivanhih/cursor-studio` 发布正式 Release。标签使用 `vX.Y.Z`，版本应与 `package.json` 一致。上传构建生成的两个产物并保留原文件名。

- `CursorStudio-Setup-vX.Y.Z-Win11-x64.exe`
- `CursorStudio-Portable-vX.Y.Z-Win11-x64.zip`

软件根据安装方式选择更新包，校验 GitHub 提供的文件大小与 SHA-256 后才暂存更新。退出软件时可自动安装已下载的更新，也可从设置或托盘选择「重启并更新」。从 WebView2 旧版迁移时，需要先手动安装或解压一次 Electron 版。
