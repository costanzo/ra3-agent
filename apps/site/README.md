# RA3 Agent 项目站

项目站采用 Astro、TypeScript 和 Tailwind CSS。[首页](src/pages/index.astro)展示单机遭遇战与机器人开发流程。[下载安装](src/pages/guide/index.astro)区分内测版与当前源码版，[开发者指南](src/pages/developer/index.astro)提供独立项目和桌面端示例。单位图鉴另收录原版 1.12 遭遇战与多人模式的三阵营可生产单位及帝国纳米核心，以及少量战役和伴生单位。

## 本地运行

需要 Node.js 22.23.4 或更高版本。在仓库根目录运行。

```sh
npm --prefix apps/site ci
npm --prefix apps/site run dev
npm --prefix apps/site run build
```

打开开发服务器打印的根地址 `/`。默认生产构建也从根路径提供页面与静态资源。

GitHub Pages 部署读取 `dist/`。在仓库的 Settings → Pages → Source 选择 GitHub Actions 后，可以运行 `Deploy project site` 工作流。它读取 GitHub Pages 分配的域名和路径。当前项目仓库的默认地址是 `https://costanzo.github.io/ra3-agent/`。要使用 `https://costanzo.github.io/`，需从 `costanzo/costanzo.github.io` 仓库发布。

## 更新官网

- 在仓库内构建。站点复用 [R3 字标](../../design/public/r3.svg)和[共享目录](../../contracts/game-catalog.json)中的建筑名，按 [Bot 元数据](../../framework/examples/)统计项目模板和桌面内置机器人。启动器与框架无需预先构建。
- [下载链接](src/data/project.ts)指向已经发布的内测版。发布新包后核对 GitHub 附件、版本清单、首次使用步骤和离线命令，再更换清单引用和 [Pages 工作流](../../.github/workflows/site-pages.yml)里的对应路径。
- 首页截图来自本地隔离演示。更新时保留完整窗口，用同尺寸 WebP 替换 `public/desktop-*.webp`，同步记录来源。

## 图鉴数据

`src/data/unit-notes.tsv` 保存中文名、英文名和原创介绍。`src/data/units.json` 保存生成的数值与原始模板引用，随站点源码提交，让常规构建只使用锁定的数据快照。

更新时取得 [EA 的 Modding Support 仓库](https://github.com/electronicarts/CnC_Modding_Support) 的 `3aad8e412961ab543192ae70f8503dc8e178e095` 提交，再运行以下命令。

```sh
python3 apps/site/scripts/import-units.py "/path/to/CnC_Modding_Support/Red Alert 3/Xml"
```

导入器检查每个生产模板是否有图鉴条目，以及三阵营可生产名单与关键字段。更新源提交前须复核 EA 许可条款与原版 1.12 实机差异。运行 `npm --prefix framework test` 可核对所有出厂模板及基础价格。陆地和水上出厂的同一单位分别校验，图鉴中仍共用详情页。
