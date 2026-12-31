# RA3 Agent 项目站

项目站采用 Astro、TypeScript 和 Tailwind CSS。[首页](src/pages/index.astro)展示单机遭遇战与机器人开发流程。[下载安装](src/pages/guide/index.astro)区分内测版与当前源码版，[开发者指南](src/pages/developer/index.astro)提供独立项目和桌面端示例。单位图鉴另收录原版 1.12 遭遇战与多人模式的三阵营可生产单位及帝国纳米核心，以及少量战役和伴生单位。

## 本地运行

需要 Node.js 22.23.4 或更高版本。在仓库根目录运行。

```sh
npm --prefix apps/site ci
npm --prefix apps/site run dev
npm --prefix apps/site run build
```

打开开发服务器打印的地址。生产构建完成后，运行 `npm --prefix apps/site run preview` 预览 `dist/` 中的静态站点。

## Vercel 部署

[官网](https://www.ra3agent.com/)由 Vercel 从 `main` 分支自动部署。项目根目录为 `apps/site`，构建命令为 `npm run build`，输出目录为 `dist`。保持 Vercel 允许构建时读取项目根目录外的仓库文件，以便引用共享数据和字标。

Vercel 域名设置将 `ra3agent.com` 永久跳转到 `www.ra3agent.com`。[路由配置](vercel.json)将旧地址 `ra3-agent.vercel.app` 的访问者带到官网对应页面，保留独立的预览地址。[Astro 配置](astro.config.mjs)中的 `site` 决定规范网址、分享链接和站点地图的域名。

发布后，检查 [robots.txt](https://www.ra3agent.com/robots.txt) 和[站点地图索引](https://www.ra3agent.com/sitemap-index.xml)，并核对[下载页](https://www.ra3agent.com/guide/)与[图鉴详情页](https://www.ra3agent.com/units/guardian-tank/)的规范网址是否保留各自的路径。

## 更新官网

- 在仓库内构建。站点复用 [R3 字标](../../design/public/r3.svg)和[中文词表](../../game-data/localization/zh-CN.json)中的建筑名，按 [Bot 元数据](../../framework/examples/)统计项目模板和桌面内置机器人。启动器与框架无需预先构建。
- [下载链接](src/data/project.ts)指向已经发布的内测版。先核对 GitHub 上的 `RA3-Agent.zip` 和 `SHA256SUMS`，再更新仓库内版本清单的引用和首次使用步骤。开发者指南使用桌面模板和仓库示例，独立项目包仅供本地构建和 CI 验证。
- 首页截图来自本地隔离演示。更新时保留完整窗口，用同尺寸 WebP 替换 `public/desktop-*.webp`，同步记录来源。

## 图鉴数据

[家族列表](../../game-data/catalog/roster.json)维护模板、分类和页面路径。[本地化目录](../../game-data/localization/)保存中英文名称、原创介绍和图鉴武器标签。图鉴与 SDK 共用[单位形态](../../game-data/catalog/unit-profiles.json)、[护甲](../../game-data/catalog/armors.json)和[武器与弹头](../../game-data/catalog/weapons.json)。常规构建直接读取仓库内的快照，修改文案无需重新导入 XML。

更新时从 [EA 的 Modding Support 仓库](https://github.com/electronicarts/CnC_Modding_Support) 取得[清单](../../game-data/manifest.json)中 `sourceRevision` 指定的提交，再运行以下命令。

```sh
python3 apps/site/scripts/import-units.py "/path/to/CnC_Modding_Support/Red Alert 3/Xml"
python3 scripts/import-weapons.py "/path/to/CnC_Modding_Support/Red Alert 3/Xml"
python3 -m unittest discover -s scripts -p "test_ra3*.py"
```

两条导入命令都支持追加 `--check` 只读比对。导入器检查生产模板、引用、继承、宏和关键字段。更新源提交前须复核 EA 许可条款与原版 1.12 实机差异。运行 `npm --prefix framework test` 可核对出厂模板、基础价格、护甲与武器引用。陆地和水上出厂的同一单位分别校验，图鉴中仍共用详情页。
