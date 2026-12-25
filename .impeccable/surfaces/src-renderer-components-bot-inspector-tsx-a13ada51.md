---
version: 1
slug: "src-renderer-components-bot-inspector-tsx-a13ada51"
primary_target: "apps/desktop/src/renderer/components/bot-inspector.tsx"
related_targets: ["apps/desktop/src/renderer/components/workspace.tsx", "apps/desktop/src/renderer/index.tsx", "apps/desktop/src/renderer/replay.css"]
---

## Direction contract
THESIS  从对战记录进入独立复盘页，用整个窗口观察每一帧的战场位置和指令。
OWN-WORLD  复用指挥中心深浅主题、地图、蓝色己方、珊瑚色可见敌方和战场播报，绿色标出时间与选择。
STORY  从每局一行的列表打开录制，悬停标记直接辨认单位和建筑。拖动时间轴或点播报，地图、走势、指令与回执一起回到选中时刻。可单步、播放、暂停、调速和比较策略。返回时保留对战记录的筛选和位置。
FIRST VIEWPORT  顶部返回对战记录，不占用工作台侧栏。左侧大地图与当前指令，右侧三条曲线和可切换的播报、决策详情。播放键和时间轴在下，窄屏先地图与控件。
FORM  seed: none (pinned) “复盘可以作为一个单独的页面，点击之后进入复盘页面，这样可以展示的空间更大”
FINISH  unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
