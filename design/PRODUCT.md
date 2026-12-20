# RA3 Agent 原型站

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

TypeScript、React、React Router、Vite、shadcn/ui、Tailwind CSS 和 Zustand。

## Users

项目维护者和开发者需要在实现桌面功能之前试用多个界面版本，选定后将界面移入 Electron。

## Product Purpose

验证从选择机器人和配置方案、启动对战到复盘的完整流程。工作台按对战中心、机器人、对战记录、设置和独立对战页组织。原型库支持在同一组场景里比较不同布局。

## Operating Context

本地浏览器独立运行。每个版本都有可重复打开的场景。桌面现有术语和状态约束来自
`../apps/desktop/src/renderer/components/battle.tsx` 和 `../apps/desktop/src/renderer/lib/use-battle.ts`。

## Capabilities and Constraints

通用设置由应用管理，每个机器人可以有多套配置方案。对战会话跨页面保持，接管需要主动授权。原型仅用模拟数据，不启动游戏，不发送指令，不连接模型。定稿后由桌面端接入真实数据、权限检查和操作。
