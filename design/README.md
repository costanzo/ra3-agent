# RA3 Agent 原型库

用相同场景试用多个设计方案，再将选定的界面移入 Electron。这里是可单独运行的 Vite 项目，使用 React、TypeScript、Tailwind CSS、shadcn/ui 和 Zustand。所有对局、机器人操作和地图都是模拟内容。

## 开始评审

需要 Node.js 22.12+ 和 npm。在仓库根目录运行以下命令，首次安装只需要 `design/` 的锁文件。

```sh
npm --prefix design ci
npm --prefix design run dev
```

打开 Vite 打印的地址，默认进入「对战中心」。试选「双兵营快攻 → 激进快攻」，点「编辑方案」修改储备，保存后回到首页。选择「演示模式 → 启动对战 → 模拟入局」。看到「仅观察」后再启用自动指挥。

## 工作台与路由

[App.tsx](src/App.tsx) 用 React Router 的 HashRouter 管理工作台、独立对战布局和原型库。各模块按需加载。

点击侧边栏右上角的箭头可切换图标模式。鼠标悬停或用 Tab 聚焦图标能查看名称，刷新后保留选择。窗口宽度不超过 880px 时自动使用带文字的顶部导航。

| 入口 | 可以试用的流程 |
| --- | --- |
| [对战中心](src/workbench/Play.tsx) `#/play` | 选机器人、配置方案和模式，预览策略，启动或返回当前对战 |
| [机器人](src/workbench/bots/Bots.tsx) `#/bots` | 通过 `new` 从模板创建机器人。`:botId` 下有 `profiles`、`profiles/:id`、`versions` 和 `debug` |
| [对战](src/workbench/BattleLayout.tsx) `#/battle` | 入局后进入指挥中心，子页为战场数据 `data` 和运行日志 `logs`。旧的 `map`、`advisor` 入口回到指挥中心。无会话时返回首页 |
| [对战记录](src/workbench/history/History.tsx) `#/history` | 按结果和关键词筛选，通过 `:matchId` 看详情，点事件跳到 `:matchId/replay?t=秒数` |
| [设置](src/workbench/settings/Settings.tsx) `#/settings` | 默认 `general`，另有 `appearance`、`game`、`models`、`advanced`、`about` |

设置、机器人及各自的配置方案、最近选择和记录保存在当前浏览器的本地存储。配置方案按 ID 引用模型，参谋可以单独选模型。深色、浅色和跟随系统可切换。语言暂限简体中文。系统与游戏选项只展示配置流程。模型测试仅校验格式，不接收密钥，不发起服务请求。

[对战会话](src/workbench/session.ts) 独立于路由。切换到其他工作台页面仍能暂停或返回。启动时固定本局方案，之后修改只影响下次启动。取消启动不记战绩，入局后点「结束对局」会保存记录并打开详情。刷新会清空未结束的模拟会话。实机模式只模拟连接过程，日志、时间和回放轨迹均为示例。

## 试用指挥中心

1. 在地图或编组列表中选择火力组，点击「回防基地」。也可以直接在战局参谋输入「让 2 组回防」。观察时可以提问、拟令。点「启用自动指挥」后，再点「确认下达」才会改变任务。
2. 进入「战场数据」，展开我方标枪导弹兵，核对成员任务。切换到「建筑」，可以筛选我方或当前可见的敌方。进入「运行日志」，筛选「指令」查看回执。
3. 返回「指挥中心」。暂停机器人时战场继续更新。模拟快照过期时保留最后一帧，停止更新、提问和发令。换组、暂停、撤回控制权或快照过期会取消待发指令，恢复后仅观察。

[模拟战场](src/workbench/command/simulation.ts) 从 06:42 开始，每分钟循环演示生产、建造、占领与战损。每分钟收入统计最近 60 秒采矿和油井入账，不扣除支出。四个示例编组覆盖本局全部我方单位，地图虚线仅示意任务方向，不模拟寻路。实际 SDK 允许单位未编组。

[战局参谋](src/workbench/command/advice.ts) 只用本地规则回答战况、经济和编组问题。对话和草稿在本局跨页保留，结束时仅把状态变化、已确认指令和战场事件写入记录。参谋不访问模型，指令不发送到游戏。

## 单独比较对局布局

左侧「原型库」进入 `#/studio`。试着点击地图编号或部队行，再切到「部队优先」。两版共用同一份快照，准备页也共用。评审时可以分别验证下面三个问题。

| 要验证的问题 | 操作 |
| --- | --- |
| 机器人何时获得控制权？ | 选「准备对战」，选择机器人，准备对战，模拟入局。确认先观察，再主动启用自动指挥 |
| 怎样最快找到一支小队？ | 在两版里分别选择「标枪导弹兵」，核对任务和对应位置 |
| 数据过期时还能做什么？ | 选「快照过期」，查看上一帧和当前限制。点「模拟恢复」后应回到观察 |

工具栏可复制当前链接、隐藏工具栏或重置。按 Esc 恢复工具栏。重置会保留方案，回到默认场景和默认机器人。

链接格式为 `#/studio/原型/方案/场景?参数`，例如 `#/studio/battle/units/stale?bot=rush`。旧的 `#/battle/units/stale?bot=rush` 会自动跳转。刷新和历史导航会恢复布局、场景和机器人。选中哪支部队只保留在当前界面。链接指向本机时，其他开发者可在相同代码版本上启动站点，把 `#` 开头的部分接到自己的地址后。记录评审结论时一并注明 Git 提交。

## 增加原型

1. 在 [src/prototypes](src/prototypes/) 下为每个功能建一个目录。参考 [battle/index.ts](src/prototypes/battle/index.ts) 声明方案和场景。Vite 自动发现一级子目录的 `index.ts`，工具栏按注册项生成。
2. 在目录中添加 `Preview.tsx`，默认导出接收 [PreviewProps](src/studio/route.ts) 的组件。用 `scene` 和 `params` 找到模拟数据，通过 `change({ scene: 'empty' })` 等回调切换场景。`params` 整体替换，只存可公开的评审选项。
3. 将实际界面拆成接收数据和回调的 React 组件。局部样式放在 CSS Modules，多个原型确实共用的控件放进 [components/ui](src/components/ui/)。[全局样式](src/styles.css) 维护语义颜色与字体。工作台按模块拆分 Zustand 状态，独立评审场景使用 URL 和局部状态，避免覆盖当前对战。

例如，新建 `src/prototypes/robots/index.ts` 后可使用下面的入口，另建同目录的 `Preview.tsx` 实现界面。

```ts
import { lazy } from 'react';
import type { Prototype } from '@/studio/route';

export default {
  id: 'robots',
  label: '机器人',
  versions: [{ id: 'list', label: '列表' }],
  scenes: [
    { id: 'ready', label: '已导入' },
    { id: 'empty', label: '暂无项目' },
  ],
  Preview: lazy(() => import('./Preview')),
} as const satisfies Prototype;
```

原型 ID 全站唯一。方案和场景 ID 在各自列表内唯一，用英文小写和短横线，首项为默认值。同一功能新增方案时保留旧 ID，在 `versions` 追加一项。布局接近时复用组件和数据，交互差异较大时由 `Preview` 按版本加载独立组件。这样可以分别演进，不用复制整个网站。

## 定稿与移植

- 记录选定的链接、提交和验收场景。对局示例的 [Preview](src/prototypes/battle/Preview.tsx) 负责连接评审工具， [BattleScreen](src/prototypes/battle/BattleScreen.tsx) 接收展示数据和操作回调。只迁移选定布局、交互与必要样式，模拟场景、示意地图、工具栏和路由留在这里。
- 桌面端沿用 [useBattle 和 canTakeControl](../apps/desktop/src/renderer/lib/use-battle.ts)、真实地图和 IPC。重新核对快照时效、对局 ID 和授权。桌面当前通过 [styles.css](../apps/desktop/src/renderer/styles.css) 加载样式，将局部规则适配到 [battle.css](../apps/desktop/src/renderer/battle.css)，对齐桌面变量、断点、按钮与图标依赖。
- 桌面和原型分别构建。生产代码不从 `design/` 导入，评审也不依赖 `window.ra3`、Bridge 或游戏。移植后按 [仓库验证流程](../AGENTS.md) 另做演示和实机验证。

## 验证原型

```sh
npm --prefix design test
npm --prefix design run build
npm --prefix design run preview
```

Vitest 检查状态转换、链接解析、方案切换、重置和浏览器历史。构建先运行 TypeScript 检查，再生成 `design/dist/`。预览时检查桌面和窄屏下的实际操作。
