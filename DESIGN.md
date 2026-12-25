---
name: RA3 Agent
description: 红色警戒 3 的机器人对战与调试工作台
colors:
  canvas: "#111410"
  panel: "#191e17"
  divider: "#30372b"
  row-hover: "#22291e"
  text: "#ecede4"
  muted-text: "#a5ab9c"
  connected: "#c7e48b"
  attention: "#f0c28a"
typography:
  brand:
    fontSize: "18px"
    fontWeight: 700
    letterSpacing: "-0.035em"
  headline:
    fontSize: "34px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.055em"
  metric:
    fontSize: "21px"
    fontWeight: 650
  title:
    fontSize: "17px"
    fontWeight: 650
  body:
    fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "14px"
    fontWeight: 400
  label:
    fontSize: "13px"
    fontWeight: 400
  table-heading:
    fontSize: "12px"
    fontWeight: 550
rounded:
  panel: "12px"
spacing:
  status-gap: "8px"
  component-gap: "16px"
  panel-inline: "18px"
  compact-gutter: "20px"
  section-gap: "26px"
  desktop-gutter: "28px"
  desktop-top: "34px"
components:
  connection-pending:
    textColor: "{colors.muted-text}"
    typography: "{typography.label}"
  connection-ready:
    textColor: "{colors.connected}"
    typography: "{typography.label}"
  connection-offline:
    textColor: "{colors.attention}"
    typography: "{typography.label}"
  metrics-panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.panel}"
  units-panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.panel}"
  units-row-hover:
    backgroundColor: "{colors.row-hover}"
  units-empty:
    textColor: "{colors.muted-text}"
    typography: "{typography.body}"
  snapshot-fresh:
    textColor: "{colors.muted-text}"
    typography: "{typography.label}"
  snapshot-stale:
    textColor: "{colors.attention}"
    typography: "{typography.label}"
---

# RA3 Agent 设计规范

## Overview

**玩家在「对战中心」选择机器人并决定开局是否自动指挥。**

界面采用深绿色底色和略亮的面板。侧栏提供「对战中心、机器人、对战记录、设置」。玩家在对战中心选择机器人并准备对战，可点「管理机器人」查看所选机器人的详情。启动机器人后，控制栏在各页显示名称、模式和可用操作。切换页面保留机器人调试标签。

应用自动准备对局，「设置 → 游戏」通过演示开关切换模式。在对局中标明实机或演示，快照过期时单独提示。

- 未入局时展示机器人、模式与准备操作。首次选中「盟军自动对战」，后续沿用最近选择。实心浅绿按钮指向当前主要操作。
- 对局中优先展示玩家、资源和小地图，旁边列出指令与小队状态，单位明细在下方。
- 资金和坐标采用等宽数字，便于连续刷新时比较。
- 连接、等待和过期都有直白的文字提示。

视觉基线来自当前 Electron 渲染器。shadcn/ui 的 Card 和 Table 使用同一套面板、边框和文字色。[界面结构与状态](apps/desktop/src/renderer/index.tsx) · [通用样式](apps/desktop/src/renderer/styles.css) · [对战样式](apps/desktop/src/renderer/battle.css)

## Colors

- **浅绿**用于已连接的状态圆点和文案。
- **浅琥珀色**用于连接中断和快照过期。过期提示位于战场数据上方。
- **深绿背景和面板**把应用外壳与内容区分开。面板轮廓、摘要分栏和表格行使用同一分隔线色，悬停行使用略亮的色面。
- **暖白文字**用于标题、摘要数值和表格内容。次要文字色用于标签、数据来源、更新时间与空状态说明。

## 品牌标志

[R3 字标](design/public/r3.svg)用字母 R 内部的留白构成数字 3。桌面端和设计原型共用这份 SVG。深色背景上用浅绿 `#c7e48b`，浅色背景上用深绿 `#416524`。标志与产品名间隔 10 px。桌面端固定显示完整侧栏，「设置」靠底部。窗口宽度不超过 720 px 时，顶栏隐藏产品名，保留标志和导航文字。

- 桌面侧栏用 27 px，窄窗口顶栏用 22 px。原型工作台用 28 px，原型库工具栏用 20 px。
- 系统图标使用墨绿 `#111410` 圆角底，保留透明外角。[PNG](apps/desktop/assets/icon.png) 用于通用窗口和 Dock，[多尺寸 ICO](apps/desktop/assets/icon.ico) 用于 Windows 窗口和可执行文件。改动字标时同步导出这两份资源。

## Typography

全界面沿用系统无衬线字体，中文依次回退到苹方、微软雅黑和通用无衬线字体。

- 准备页标题为 30 px，管理与设置标题为 34 px，面板标题使用较小的半粗体（17 px，650）。
- 桌面品牌字样为 18 px、700 字重，窄窗口为 16 px。原型工作台使用 19 px，后半使用次要文字色。摘要数值为 21 px，游戏构建号缩到 14 px，并允许长编号换行。
- 单位行与空状态正文为 14 px。状态、时间与摘要标签为 13 px，表头为 12 px、550 字重。
- 资金和单位数量采用中文数字格式。坐标四舍五入为整数，右对齐并使用等宽数字。

## Layout

工作台主区居中，内容最大宽度为 1100 px。首页保留左上角标题，机器人选择、「开局自动指挥」复选框和「准备对战」在余下空间单列居中，最大宽度为 448 px。复选框默认勾选并记住选择。窗口宽度不超过 880 px 时导航移到顶部。

「对战记录」标题行右侧并排放搜索框和「打开录制」，下方直接展示对局列表。回放只看原始决策，离线模拟放在「机器人」的批量测试区。复盘播报的时间、分类图标和文字与内容首行居中对齐，长内容仅在第三列换行。退出复盘时恢复来源页、滚动位置和入口焦点。

摘要依次显示对局状态、资金、电力、协议点、单位数量和游戏构建。自己和队友的摘要在宽度不超过 840 px 时分为两行。窗口宽度不超过 720 px 时，主区水平留边收至 20 px，顶部留白收至 26 px，指标单元和表格的水平内边距收至 12 px。

## Elevation & Depth

画布、面板和悬停行形成从暗到亮的三层色面。1 px 细线负责界定面板边缘和内部对齐，行悬停仅改变底色。

## Shapes

摘要和单位面板共用 12 px 圆角。摘要是一个整体，由竖线划分栏目。状态圆点直径为 7 px，与文字间隔 8 px。单位面板内容随外框圆角裁切。

## Components

- **战局参谋**关闭时仅在右下角保留模型选择栏。对局中可快捷切换已保存的模型，参数编辑只在设置页提供。关闭后手动指令在编组区确认。
- **对局来源**仅在对战页显示「实机对局」或「演示对局」，点击可打开游戏设置。首页不显示后台连接或程序路径。
- **玩家标签**切换摘要中的资金、单位数量和下方的坐标表。选中的标签以浅绿文字和下划线标示。
- **摘要面板**将标签放在数值上方。电力以耗电量和实际供电量显示，耗电超过供电时数值用浅琥珀色。暂无值时显示「—」，有数据且数值为零时显示「0」。
- **战况面板**按单位、建筑和地图建筑切换。同类单位合并为一行，显示名称和数量，默认收起。展开后逐个显示血量、当前模式和坐标。建筑显示血量、生产队列和坐标。世界坐标在一列显示为 `(x, y, z)`。面板右上角显示采集时间，快照过期时保留现有行并加注「快照已过期」。
- **空状态**在对战页显示连接方式和等待原因。入局后提示快照或单位缺失，退局后清除战况，机器人持续运行时新局沿用准备时的指挥选择。
- **原生移动**在自己的单位页提供「移动单位」。进入取点后显示游戏内的快捷键和取消入口，结果通过同一位置反馈。

## Do's and Don'ts

- 用文字和状态色一起表达连接、等待或过期。
- 保持摘要指标顺序和坐标列对齐，让更新前后的数值便于比较。
- 在对战页标明演示或实机，在已有快照旁显示采集时间。
