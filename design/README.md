# RA3 Agent 原型库

用相同场景试用多个设计方案，再将选定的界面移入 Electron。这里是可单独运行的 Vite 项目，使用 React、TypeScript、Tailwind CSS、shadcn/ui 和 Zustand。所有对局、机器人操作和地图都是模拟内容。

## 开始评审

需要 Node.js 22.12+ 和 npm。在仓库根目录运行以下命令，首次安装只需要 `design/` 的锁文件。

```sh
npm --prefix design ci
npm --prefix design run dev
```

打开 Vite 打印的地址。默认进入「地图优先」的仅观察场景。试着点击地图编号或部队行，再切到「部队优先」。两版共用同一份快照，准备页也共用。评审时可以分别验证下面三个问题。

| 要验证的问题 | 操作 |
| --- | --- |
| 机器人何时获得控制权？ | 选「准备对战」，选择机器人，准备对战，模拟入局。确认先观察，再主动启用自动指挥 |
| 怎样最快找到一支小队？ | 在两版里分别选择「标枪导弹兵」，核对任务和对应位置 |
| 数据过期时还能做什么？ | 选「快照过期」，查看上一帧和当前限制。点「模拟恢复」后应回到观察 |

工具栏可复制当前链接、隐藏工具栏或重置。按 Esc 恢复工具栏。重置会保留方案，回到默认场景和默认机器人。

链接格式为 `#/原型/方案/场景?参数`，例如 `#/battle/units/stale?bot=rush`。刷新和历史导航会恢复方案、场景和机器人。选中哪支部队只保留在当前界面。链接指向本机时，其他开发者可在相同代码版本上启动站点，把 `#` 开头的部分接到自己的地址后。链接随当前代码渲染，记录评审结论时一并注明 Git 提交。

## 增加原型

1. 在 [src/prototypes](src/prototypes/) 下为每个功能建一个目录。参考 [battle/index.ts](src/prototypes/battle/index.ts) 声明方案和场景。Vite 自动发现一级子目录的 `index.ts`，工具栏按注册项生成。
2. 在目录中添加 `Preview.tsx`，默认导出接收 [PreviewProps](src/studio/route.ts) 的组件。用 `scene` 和 `params` 找到模拟数据，通过 `change({ scene: 'empty' })` 等回调切换场景。`params` 整体替换，只存可公开的评审选项。
3. 将实际界面拆成接收数据和回调的 React 组件。局部样式放在 CSS Modules，多个原型确实共用的控件放进 [components/ui](src/components/ui/)。[全局样式](src/styles.css) 维护语义颜色与字体。Zustand 只管理评审工具和导航，业务数据留在各自原型内。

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
