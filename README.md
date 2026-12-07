# Cursor Studio

Cursor Studio 是一款 Windows 11 x64 鼠标指针皮肤管理工具，使用 WinForms 和 WebView2。

- 在同一个窗口导入 ZIP 皮肤包或文件夹。
- 预览静态 CUR 和动态 ANI，悬停预览可选 1、3、6 或 9 格。
- 单独替换某个角色的指针，或恢复它在这套皮肤里的原始映射。
- 调整指针大小、应用到 Windows，并可撤销上次应用。

## 构建

在 Windows 11 x64 上，使用 PowerShell 7.4 或更新版本，从仓库根目录运行。

```powershell
./packaging/Build-Trial.ps1 -OutputDirectory ./dist
```

构建脚本会在需要时从 NuGet 下载 WebView2 SDK。便携版 ZIP 和当前用户安装包会生成在 `dist/`。默认生成的安装包未签名。

## 使用

运行软件需要 Microsoft Edge WebView2 Runtime。使用便携版时，完整解压 ZIP 后打开 `CursorStudio-Desktop.exe`。

点「导入皮肤」选择 ZIP 或文件夹，确认角色映射后保存。打开皮肤可以预览，点「应用到 Windows」使映射和指针大小生效。

导入的皮肤保存在本机的 `%LOCALAPPDATA%\CursorStudio\library`。
