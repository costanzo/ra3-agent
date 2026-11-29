---
name: RA3 Agent
description: 红色警戒 3 的只读桌面战况查看器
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
    fontSize: "22px"
    fontWeight: 750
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

**玩家先确认启动器连接，再读取当前对局。**

界面采用深绿色底色和略亮的面板。顶部显示产品名和连接状态，下方依次是对局概要和单位坐标。组队时在概要上方选择玩家。演示数据与原生检测通过标题旁的文字区分。

连接状态与快照新鲜度各有固定位置。这样即使启动器仍在线，玩家也能看出单位列表是否已经过期。

- 对局摘要与单位明细按读取顺序上下排列。
- 资金和坐标采用等宽数字，便于连续刷新时比较。
- 连接、等待和过期都有直白的文字提示。

视觉基线来自当前 Electron 渲染器。shadcn/ui 的 Card 和 Table 使用同一套面板、边框和文字色。[界面结构与状态](apps/desktop/src/renderer/index.tsx) · [样式](apps/desktop/src/renderer/styles.css)

## Colors

- **浅绿**用于已连接的状态圆点和文案。正在连接时，这两者使用次要文字色。
- **浅琥珀色**用于连接中断和快照过期。断连标在顶栏，过期标在单位面板内。
- **深绿背景和面板**把应用外壳与内容区分开。面板轮廓、摘要分栏和表格行使用同一分隔线色，悬停行使用略亮的色面。
- **暖白文字**用于标题、摘要数值和表格内容。次要文字色用于标签、数据来源、更新时间与空状态说明。

## Typography

全界面沿用系统无衬线字体，中文依次回退到苹方、微软雅黑和通用无衬线字体。

- 对局概览是主标题（34 px，700），面板标题使用较小的半粗体（17 px，650）。
- 品牌字样为 22 px，前半加重，后半使用次要文字色。摘要数值为 21 px，游戏构建号缩到 14 px，并允许长编号换行。
- 单位行与空状态正文为 14 px。状态、时间与摘要标签为 13 px，表头为 12 px、550 字重。
- 资金和单位数量采用中文数字格式。坐标四舍五入为整数，右对齐并使用等宽数字。

## Layout

顶部横栏最小高度为 66 px，产品名居左，连接提示居右。主区居中，内容最大宽度为 1100 px。默认页面水平留边 28 px、顶部留白 34 px，摘要与单位面板之间留 26 px。

摘要依次显示对局状态、资金、电力、协议点、单位数量和游戏构建。自己和队友的摘要在宽度不超过 840 px 时分为两行。窗口宽度不超过 720 px 时，主区水平留边收至 20 px，顶部留白收至 26 px，指标单元和表格的水平内边距收至 12 px。

## Elevation & Depth

画布、面板和悬停行形成从暗到亮的三层色面。1 px 细线负责界定面板边缘和内部对齐，行悬停仅改变底色。

## Shapes

摘要和单位面板共用 12 px 圆角。摘要是一个整体，由竖线划分栏目。状态圆点直径为 7 px，与文字间隔 8 px。单位面板内容随外框圆角裁切。

## Components

- **连接提示**由圆点和文字组成，文字明确区分「正在连接」「启动器已连接」「启动器未连接」。
- **玩家标签**切换摘要中的资金、单位数量和下方的坐标表。选中的标签以浅绿文字和下划线标示。
- **摘要面板**将标签放在数值上方。电力以耗电量和实际供电量显示，耗电超过供电时数值用浅琥珀色。暂无值时显示「—」，有数据且数值为零时显示「0」。
- **战况面板**按单位、建筑和地图建筑切换。同类单位合并为一行，显示名称和数量，默认收起。展开后逐个显示血量、当前模式和坐标。建筑显示血量、生产队列和坐标。世界坐标在一列显示为 `(x, y, z)`。面板右上角显示采集时间，快照过期时保留现有行并加注「快照已过期」。
- **空状态**复用单位面板。用一句话说明正在等待启动器、游戏或首份快照，或指出当前没有己方单位。对局退出时恢复为当前阶段的提示。
- **原生移动**在自己的单位页提供「移动单位」。进入取点后显示游戏内的快捷键和取消入口，结果通过同一位置反馈。

## Do's and Don'ts

- 用文字和状态色一起表达连接、等待或过期。
- 保持摘要指标顺序和坐标列对齐，让更新前后的数值便于比较。
- 在源标签标明「演示数据」或「原生检测」，在已有快照旁显示采集时间。
