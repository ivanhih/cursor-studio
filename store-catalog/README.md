# Cursor Studio 指针商店目录 (`cursor-studio-catalog`)

本目录用于独立的 GitHub 商店目录仓库（默认 `ivanhih/cursor-studio-catalog`）。Cursor Studio 会在商店页拉取 `main/catalog.json`，实际皮肤包依然直接从原作者的 GitHub 仓库下载。

## 目录结构

- `catalog.json`：皮肤目录清单（Schema v1）。

## 添加新皮肤

在 `catalog.json` 的 `entries` 数组中新增对象，并提交 Pull Request（或在软件内点击「投稿皮肤」提交 Issue）：

- `id`：唯一标识（仅小写字母、数字和短横线）。
- `name`：显示名称。
- `author`：作者名。
- `version`：当前已知版本号（例如 `v1.0.0`）。
- `repository`：原作者 GitHub 仓库（`owner/repo`）。
- `license`：授权协议（如 `MIT`、`GPL-3.0`、`CC BY-NC 4.0`）。
- `summary`：简短介绍。
- `categories`：分类标签数组（如 `["游戏", "二次元", "动态"]`）。
- `folder`：ZIP 压缩包内指针所在子目录（根目录填 `""`）。
- `filenameTemplate`：Release 资产文件名模板（支持 `{tag}` 与 `{tag:strip:<prefix>}`），或改用 `archivePath` 指定仓库内 ZIP 路径。
- `preview`：1–3 张卡片预览图链接，必须位于 `https://raw.githubusercontent.com/`。
- `rolePreviews`：15 个标准角色对应的预览图链接数组（无单角色预览的位置填 `null`）。
- `files`：按标准顺序排列的 15 个 `.cur` / `.ani` 文件名数组。
