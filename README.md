# RA3 Agent

红色警戒 3 战况查看器。Electron 显示对局状态、己方资金和单位坐标。Rust Bridge 通过本地 HTTP 提供查询，并支持向 Windows 前台游戏窗口发送指挥和生产操作。

## 快速开始

需要 Rust、Node.js 22.12 或更高版本，以及 npm。在仓库根目录打开两个终端，先构建并启动演示服务。

```sh
cargo build --locked --manifest-path apps/launcher/Cargo.toml --workspace
./apps/launcher/target/debug/ra3-agent-launcher --demo
```

再构建并启动 Electron。

```sh
npm --prefix apps/desktop ci
npm --prefix apps/desktop run build
npm --prefix apps/desktop start
```

演示可在本地查看菜单、对局和快照过期。Windows 原生模式支持匹配的 Steam TUC 1.12 构建，可读取本地玩家的单位数量和世界坐标。识别到本地资金对象时同时显示金额。[Windows 启动说明](apps/README.md)

## 项目目录

| 目录 | 内容 |
| --- | --- |
| `apps/launcher/` | Rust workspace，包含启动器 `cli/`、本地 HTTP 服务 `bridge/` 和游戏接入库 `game/` |
| `apps/desktop/` | Electron、React 和 shadcn/ui 界面 |
| `apps/site/` | Astro 项目站和红色警戒 3 三阵营单位图鉴，[本地运行与部署说明](apps/site/README.md) |
| `contracts/` | [OpenAPI 3.1 契约](contracts/openapi.yaml)，定义状态、快照、指挥和生产接口 |

## 致谢

RA3 Agent 在设计游戏接入、战场快照和本地 HTTP 接口时，借鉴了 Ra3-Copilot 的架构与公开文档。RA3 Agent 可独立构建和运行。[Ra3-Copilot 项目](https://github.com/ProbiusOfficial/Ra3-Copilot)
