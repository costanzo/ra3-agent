# RA3 Agent 原型站

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

TypeScript、React、Vite、shadcn/ui、Tailwind CSS 和 Zustand。

## Users

项目维护者和开发者需要在实现桌面功能之前试用多个界面版本，选定后将界面移入 Electron。

## Product Purpose

在同一组场景里比较不同方案。首个对象是对局页，重点是准备、观察、接管和快照过期时的操作。

## Operating Context

本地浏览器独立运行。每个版本都有可重复打开的场景。桌面现有术语和状态约束来自
`../apps/desktop/src/renderer/components/battle.tsx` 和 `../apps/desktop/src/renderer/lib/use-battle.ts`。

## Capabilities and Constraints

原型使用模拟数据。定稿后由桌面端接入真实数据、权限检查和操作。原型不启动游戏，不发送指令，不作为实机验证证据。
