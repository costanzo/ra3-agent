---
version: 1
slug: "workbench"
primary_target: "src/workbench/Play.tsx"
related_targets: ["src/workbench", "src/App.tsx"]
---

# 桌面工作台原型

Operate。开发者和玩家在浏览器中试用启动、机器人配置、对战、历史与设置。所有操作限于本地模拟。

## Direction contract

THESIS — 启动前决定谁来指挥和采用的方案，入局后再授权。切到设置、配置或记录不应中断对局。

OWN-WORLD — 沿用对局原型的深绿色主界面、系统字、浅绿主操作及示意地形。浅色和系统主题用同一语义色体系。工具栏留在原型库。

STORY — 选机器人和方案，右侧预览随选择更新。进入对战后可随时暂停。结束后在记录里回看这次操作。

FIRST VIEWPORT — 左侧常驻导航，设置置底。主区左侧为机器人、方案、模式与启动按钮，右侧为战术示意图和方案数据。下方最近记录直达详情。窄屏先显示启动流程。

FORM — 沿用已确认的主导航与对战、设置独立布局方案，扩展现有对局界面。

FINISH — 检查实际渲染、交互、窄屏与状态隔离，保留原型库兼容入口。
