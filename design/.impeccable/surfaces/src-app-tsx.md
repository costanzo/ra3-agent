---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: ["src/prototypes/battle"]
---

# 对局原型评审

Operate。开发者在同一份模拟对局上切换方案。沿用桌面对局术语，生产页面和原型工具分离。当前尚未选定迁移方案。

## Direction contract

THESIS — 打开链接即可操作所选对局，切换布局时保留场景和机器人。

OWN-WORLD — 沿用桌面深绿和暖白，在低亮度屏幕上对照游戏。浅绿标记主要操作，琥珀色提示风险。原型工具条与对局有清楚的界线。

STORY — 可从准备进入观察，主动接管、暂停。过期保留数据且阻止接管，退局清空。切换方案时同一批单位与任务在地图和表格中互相对应。

FIRST VIEWPORT — 顶部紧凑工具条选择版本和场景，下方左侧以岛屿地形图定位单位，右侧显示本局指挥权、操作和部队。另一方案以明细为主。窄屏先展示指挥权。选择单位时地图定位，尊重减弱动态偏好。

FORM — 现有对局页的两种局部布局，沿用项目 DESIGN.md。seed: none (unavailable)

FINISH — unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
