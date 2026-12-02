# Token Monitor — 文件夹同步插件

[![CI](https://github.com/zhouxiaobei123/token-monitor-folder-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/zhouxiaobei123/token-monitor-folder-sync/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Token Monitor](https://img.shields.io/badge/Token%20Monitor-%E2%89%A50.102.0-8b5cf6.svg)](https://javis-ai.com/token-monitor/)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-339933.svg)](https://nodejs.org/)

[English](README.md) · **简体中文**

通过**微力同步（Verysync）**或任意文件夹同步工具，在多台设备之间同步 Token
Monitor。它适合无法让所有设备访问同一个 Hub 的场景，替代官方的 Hub / iCloud Drive
同步方式。

插件在本机 `127.0.0.1` 上运行官方 Token Monitor Hub，并把 Token Monitor 切换为
**Connect to a hub** 模式指向它。每台设备只往共享文件夹写一份自己的快照；每台设备
再读取其他人的快照喂给本地 Hub。因为本地 Hub 已经聚合了所有设备，Token Monitor
**原生的首页、托盘、Home 模块和设备视图**会直接显示合并后的数据，不需要另做一个
仪表盘。

```
设备 A                                     设备 B
┌──────────────────────────┐               ┌──────────────────────────┐
│ Token Monitor（客户端）   │               │ Token Monitor（客户端）   │
│        │ HTTP            │               │        │ HTTP            │
│        ▼                 │               │        ▼                 │
│ 插件：本地 Hub            │               │ 插件：本地 Hub            │
│        │ 导出/导入        │               │        │ 导出/导入        │
└────────┼─────────────────┘               └────────┼─────────────────┘
         │                                          │
         └──────────► 共享文件夹 ◄───────────────────┘
                    （微力同步 / Verysync）
                    devices/A-xxxx.json
                    devices/B-yyyy.json
```

## 要求

- Token Monitor **0.102.0 或更新版本**，并已启用插件。
- 允许插件后端在后台运行。首次启用插件时 Token Monitor 会询问；必须同意，否则关闭
  插件页面后同步会停止。
- 每台设备都要保持 Token Monitor 运行。
- 一个通过微力同步（或 Syncthing 等）在设备间复制的文件夹。

## 安装

两种方式：

- **导入文件夹**：Token Monitor → 设置 → 插件 → 导入文件夹，选择本目录，查看代码
  和显示位置，然后选择 **信任、安装并启用**。
- **导入安装包**：用 Token Monitor 仓库里的
  `node scripts/build-plugin-package.js` 打包成 `folder-sync.tmplugin` 后导入。

插件设置页会自动打开。把**同步文件夹**填成共享文件夹在本机的路径，然后点击
**启用文件夹同步**。

## 微力同步设置步骤

1. 在一台设备上创建文件夹，例如 `D:\Sync\TokenMonitor`。
2. 把它加入微力同步，并分享给其他设备。
3. 在每台设备上等待微力同步创建该文件夹的本地副本。
4. 在每台设备安装本插件，填写该文件夹的**本地路径**，点击**启用文件夹同步**。
5. 确认 `devices/` 下每台设备各有一个 JSON 文件。第一次上传后，Token Monitor 的
   设备视图应该能看到它们。

插件写入的目录结构：

```
<同步文件夹>/
  devices/
    my-laptop-1a2b3c4d5e.json   # 每台设备一个文件
```

文件名包含 Device ID 的哈希。每台设备只写自己的文件，远端文件永远不会被改写，因此
微力同步的冲突副本会很少。

## 同步范围

会同步：

- Token Monitor 原本会发送给 Hub 的 token、费用、限额和每设备汇总。
- 设备记录里携带的历史数据（首页和趋势图使用）。

当前版本不同步：

- 会话正文（Token Monitor 本来就不上传）。
- 会话标题（默认留在本机）。
- 共享订阅列表（“每个账号付多少钱”）、模型别名/自定义价格，以及部分按设备的项目页
  和固定范围历史页。这些属于 Hub 侧数据，不是设备记录字段；后续版本可以单独中继。
- 远端设备的项目页、固定范围历史分页可能不完整；主要用量和趋势预览仍然可用。

## 数据与隐私

- 本地 Hub 只绑定 `127.0.0.1`，不设密码。同一台电脑上的其他进程可以访问它，和它们
  本来就能访问 Token Monitor 本地数据的情况一致。
- 快照内容是 Token Monitor 原本要发给 Hub 的设备汇总数据。它放在你自己的微力同步
  文件夹里，本插件不会把它发给任何第三方服务器。
- 启用插件时，会把启用前的 Token Monitor 同步设置（包括可能存在的旧 Hub 密钥）以
  `0600` 权限保存到插件数据目录，供**停用并恢复**使用。

## 停用 / 卸载

停用或卸载插件前，先点击**停用并恢复**。它会恢复启用文件夹同步之前的 Token Monitor
同步模式，然后停止本地 Hub。如果没有恢复就直接卸载，Token Monitor 可能仍停留在
**Connect to a hub** 模式并指向一个已经停止的本地端口；此时请在设置 →
Multi-device Sync 中手动切回 **Local**。

## 常见问题

| 现象 | 检查 |
| --- | --- |
| Token Monitor 显示 Hub 离线 | 插件后端没有运行。打开插件页面，或在首次启用时允许后台运行。 |
| `port-in-use` | 端口被占用。修改**本地 Hub 端口**（默认 17390；避开 Token Monitor Host 模式的 17321）。 |
| 看不到其他设备 | 所有设备必须指向同一个微力同步文件夹，且 Device ID 互不相同。检查 `devices/*.json`。 |
| 某台设备一直不出现 | 它的 Token Monitor 必须运行且插件已启用；查看插件状态里的 `lastExportAt`。 |
| 卸载后 App 一直离线 | 在设置 → Multi-device Sync 切回 **Local**，或重新安装插件后点**停用并恢复**。 |

## 开发与测试

插件遵循 Token Monitor 的实验性 `tmApi: 1` 契约。Node 后端没有 npm 依赖；Hub 代码
来自 Token Monitor 0.102.1（MIT，见 `NOTICE` 和 `vendor/LICENSE-token-monitor`）。

```sh
# 文件夹中继单元测试（Node 22+）
node --test test/*.test.cjs

# 增删文件后重新生成 manifest 的文件列表
node scripts/refresh-manifest.mjs

# 语法检查
for f in backend.cjs lib/*.cjs ui.mjs i18n.mjs scripts/*.mjs test/*.cjs; do node --check "$f"; done
```

### 目录结构

| 路径 | 作用 |
| --- | --- |
| `backend.cjs` | 插件后端：启动本地 Hub 与中继、切换 App 同步模式，提供 `status` / `enable` / `disable` / `syncNow`。 |
| `lib/relay.cjs` | 文件夹中继：带哈希的本机记录导出、远端快照导入、冲突与去重处理。 |
| `lib/appSync.cjs` | 读写 Token Monitor 的同步设置，维护**停用并恢复**所需的 `0600` 备份。 |
| `ui.mjs`、`i18n.mjs`、`panel.css` | 插件面板、多语言与样式。 |
| `vendor/` | 原样复制的上游 Hub 代码。 |
| `test/` | 中继单元测试（不随安装包发布）。 |
| `scripts/refresh-manifest.mjs` | 重新生成 `manifest.json` 的 `files` 列表。 |

### 打包

打包使用 Token Monitor 仓库里的脚本；它依赖 App 自己的 manifest 解析器，因此不在本
仓库中。

```sh
node /path/to/token-monitor/scripts/build-plugin-package.js . folder-sync.tmplugin
```

不打包也可以直接在 Token Monitor 里导入本文件夹测试。测试插件代码时建议使用一次性
的 Token Monitor 配置。

## 参与贡献

欢迎提交 issue 和 PR。提交前请保持零 npm 依赖，运行 `node --test test/*.test.cjs`
和 `node scripts/refresh-manifest.mjs`，并在 `CHANGELOG.md` 中记录用户可见的改动。

## 许可

MIT。见 `LICENSE` 和 `NOTICE`。本插件不是 Token Monitor 官方发布，也未获得上游项目
背书。
