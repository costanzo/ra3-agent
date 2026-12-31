# V1.0 验收与交付准备

[当前交接](README.md) · [执行清单](plan.md#release) · [验证记录](verification.md#offline-bench)

2026-12-18。修复版 `b817bbd` 完成 V1.0 本地验收。[Pool Party](r05-b817bbd-pool.md)、[Canals of Carnage](r05-b817bbd-canals.md)、[无限岛](r05-b817bbd-infinity.md)各三局均自然结算，盟军九负。[九局验收 9/9](verification.md#r05-b817bbd)与 [R05 定向实机](verification.md#r05-slope)分别留档。SDK 与 Runner 包版本为 0.1.0，Bot API 为 v1。[开发者指南](developer.md)覆盖桌面入门、兼容性、调试、迁移和回退。

<a id="pub01"></a>
## 本地发布目录

从 [v0.1.2](verification.md#pub04) 起，GitHub Release 只上传 **`RA3-Agent.zip` 和 `SHA256SUMS`**。将[版本清单](v0.1.3.json)和[发布说明](v0.1.3.md)保存在仓库的 `docs/v1/`。Bot API v2 清单填写 `sdkVersion`，省略 `runnerVersion`。旧清单保留原字段及版本校验。清单的 `sha256` 只记录 ZIP，说明中写入相同的提交和摘要。独立项目仍可按 [R04](#r04-生成和核验独立项目包) 在本地构建。

构建前同步更新 `apps/desktop/package.json` 和对应锁文件中的桌面版本号。Windows EXE、界面和包内应用清单都从这里读取版本。提交后从干净副本构建，核对解压目录中的 `revision.txt` 和 EXE 产品版本。

在冻结目录保存构建提交 `source.txt` 和已测试的 `windows/RA3-Agent.zip`。从仓库根目录运行 [stage-release.mjs](../../scripts/stage-release.mjs)。下面以 v0.1.3 为例，生成时使用尚不存在的输出目录。已有发布目录可直接运行最后一行复核。

```sh
node --test scripts/stage-release.test.mjs
node scripts/stage-release.mjs docs/v1/v0.1.3.json artifacts/pub05/frozen artifacts/releases/v0.1.3
node scripts/stage-release.mjs --check docs/v1/v0.1.3.json artifacts/releases/v0.1.3
```

工具按原样复制 ZIP，生成仅含一行的校验文件，拒绝额外文件、版本冲突和摘要不符。工具只整理本地文件。[v0.1.0](verification.md#pub01) 和 [v0.1.1](verification.md#pub03) 的五件归档保留原样。复验这两版时，使用提交 `934cbb5` 中的发布脚本和对应清单。

<a id="pub02"></a>
## 创建 GitHub 内测版

1. 在 [GitHub 新建 Release](https://github.com/costanzo/ra3-agent/releases/new)，将版本标签指向清单中记录的构建提交。发布说明和清单另存于主分支。
2. 使用 `docs/v1/<版本>.md` 的首行作为标题，去掉 Markdown 标记，其余内容作为正文。从已复核的发布目录仅上传 `RA3-Agent.zip` 和 `SHA256SUMS`。
3. 勾选 **Set as a pre-release**，不设为 Latest。清单的 `prerelease: true` 只标记本地文件，GitHub 表单需单独勾选。仓库公开，预发布同样可公开下载。若仅限受邀人员，先保留草稿，改用受限渠道分发。
4. 核对标签、公开下载地址、文件大小和摘要，再更新[官网清单引用](../../apps/site/src/data/project.ts)和[首页下载链接](../../README.md)。GitHub 自动提供的两种源码归档不计入上传附件。

实机录制、重播、结算截图、调试日志和专项宿主均留在本地。Windows 主程序、Launcher、Bridge 当前未签名。如改为签名分发，需重新核对新文件的摘要和适用的验证证据。

## R01 验收口径

以下 R01 和 R02 记录 `b817bbd` 的历史验收口径。当前开发版按 [HOST06](verification.md#host06) 验证 Bot API v2、八个模板和新的录制要求。

**版本边界（2026-12-16）** 用户将精炼厂全自动放置恢复为 V1.0 最高优先级。[DOCK02–03](plan.md#dock) 已通过。[全自动专项局](verification.md#dock03-auto)、[手放候选](verification.md#rc-manual)、[原候选](verification.md#move07)和[简单升阳专项](verification.md#dock03-manual)独立留档。全自动候选从 0/9 开始。

| 项目 | 范围 |
| --- | --- |
| 候选版本 | [修复版 `b817bbd`](verification.md#rc-recovery)。核对 `artifacts/v1-auto-rc2/` 下的提交、Windows ZIP、独立项目包和 SHA-256。外部 allied-baseline 仅使用公开 SDK。[旧版 `86cd246` 的 9 局](verification.md#r03-matrix)单独留存 |
| 原生环境 | Windows x64，Steam TUC 1.12，游戏构建指纹 `014c-50185c01-00950000-000d3ccd`。盟军，单机遭遇战，起始资金 10000。一名固定升阳帝国电脑对手，难度选择「中」（Medium）。四人地图其余两个位置留空。仅在已授权的对局使用自动指挥 |
| 通过标准 | 同一候选版本完成三张地图各连续三局，共 9 局。每局从正常出生运行到自然结算，记录开局、收入、生产与小队活动。允许胜或负。Bot 自主完成全部操作，包括首座精炼厂、扩张和补建的选址、生产和放置。保留录制和诊断 |
| 终局与隔离 | 保存正式结算画面，核对 `match_end`、`onGameEnd`、`onEnd`、名册清空和下一局新实例。断线、进程退出、人工退局和窗口无响应均按异常留档。SDK 原生 `result` 仍为 `unknown` |
| 能力与降级 | 原生提供观测、盟军开局和建造、训练、移动及姿态切换。`capabilities.moveTo` 可用时示例提交世界坐标，Bridge 采样地形高度，游戏选择路径。目标在地图内仍可能不可达。保留方向微调，缺少新能力的旧录制按原步进逻辑回放。原生暂无权威通行网格、指定目标攻击和胜负信号。其他阵营保留现有观测能力，在线对战和全阵营自动运营留待后续验收 |

### 九局矩阵

表中数字为地图数据的出生位编号，箭头左侧为玩家，右侧为电脑。开始前按坐标确认位置。

| 官方地图 | 尺寸和出生位 | 第 1 局 | 第 2 局 | 第 3 局 | 覆盖重点 |
| --- | --- | --- | --- | --- | --- |
| Infinity Isle · `map_mp_2_rao1` | 5300 × 3800。1 ≈ (1390, 1588)，2 ≈ (3981, 2188) | 2 → 1 | 1 → 2 | 2 → 1 | 二号位双矿返厂复现、坡道与战斗中的小队推进 |
| Pool Party · `map_mp_4_feasel6` | 5600 × 5600。1 左下 ≈ (1297, 1222)，2 右下 ≈ (4433, 1375)，3 右上 ≈ (4278, 4393)，4 左上 ≈ (1193, 4282) | 1 → 3 | 2 → 4 | 3 → 1 | 四出生位地图的不同开局与隔水陆路 |
| Canals of Carnage · `map_mp_2_feasel2` | 4000 × 6000。1 ≈ (604, 629)，2 ≈ (3404, 5371) | 1 → 2 | 2 → 1 | 1 → 2 | 狭长地图、陆地推进和较长行军距离 |

Battlebase Octopon（`map_mp_4_feasel5`）保留为手动采矿对照。现有自动选址在四个出生位只各找到一个合格矿位。Pool Party 的四个出生位均通过双矿开局和地形路线预检。预检只读取安装版地图数据，最终以游戏实际接受的放置和移动为准。

R03 同时复验两项已知问题。Infinity Isle 二号位核对第二辆矿车是否完成采矿、返厂和入账，记录轨迹、建筑中心和资金变化。核对小队是否实际越过坡顶并继续推进，单靠离线路线或到达坡脚不能确认。若战斗过早中断观察，可在同一构建另做短测并留档。

每次放置记录建造场、矿点、就绪、提交、落地与队列清除序号，核对矿车实际停靠、返矿与资金变化。玩家干预放置、生产、取消、调度、协议或其他操作的局单独留档。只走 API，禁止程序模拟输入。

每局按[实机记录表](verification.md#单局记录模板)留存候选提交和包摘要、具体地图和出生位、胜负证据、异常、时延和资源采样。失败局保留。变更候选后重新固定包摘要并重跑受影响的验收，连续局必须属于同一候选。S06 记录用作历史证据。

## R02 独立项目和兼容性

| 检查项 | 验证方式 |
| --- | --- |
| 五个模板 | 从候选 Windows ZIP 的工作台创建，在仓库外的新目录使用随附包离线安装、编译和回放。校验入口仅导入 SDK 公共包 |
| 旧版 Bot 与录制 | 只实现 `onStep` 的 v1 Bot 读取缺少 `roster` 和仲裁行的旧格式。旧版已编译的 allied-baseline 另用历史实机录制验证 |
| 版本不符 | 将项目声明改成 `apiVersion: 99`，检查桌面提示。用 SDK CLI 离线模拟同样声明 API 99 的 Bot，检查版本提示 |
| 独立运行与新 API | 解压候选包后按[离线指南](../../benchmarks/README.md)从空缓存执行 `npm ci --offline`、构建、模拟、批量测试和回放。验证默认 Manager、坐标移动与到达、旧版方向步进、调试绘图和耗时标注 |

[修复版 `b817bbd`](verification.md#rc-recovery) 在仓库外完成以上复测。旧脚本加载新 SDK 时，历史录制的第 409 帧因等待精炼厂队列清除而改变决策。逐帧复现历史行为需配套旧 SDK。Windows 下使用中文项目路径时，推荐本轮验证过的 Node.js 22.24.0。本机 Node.js 22.13.0 在一个中文路径加载模块时出现 `0xC0000005`，同机英文路径和同一中文路径下的 22.24.0 均通过。详见[历史兼容记录](verification.md#r02-candidate)。

## R03 自动化

[离线 CI](../../.github/workflows/offline.yml)覆盖 pull request、main 推送和手动运行。依次检查 Rust、框架测试、Electron 构建、Agent、离线交付包、120 局压力测试。手动选择 soak 时追加三局各 100000 帧。工作流不下载 Electron 可执行文件。实际窗口、Demo 循环和 Windows 实机矩阵分别留证。CI 产物保留 14 天，正式验收证据需另行归档。

离线门槛为候选全部达标、无运行或清理异常、计划事件全部恢复。延迟按同一台机器、相同输入和同一 Node 版本比较。分开观察进程 RSS 与垃圾回收后的堆占用。加速模拟时长不能替代实机长时间运行。

### Windows 测试包

[Windows CI](../../.github/workflows/windows.yml)以 Windows x64 Runner 构建和测试 Launcher、Bridge、SDK 与桌面端。它将内置 Bridge 的 `ra3-agent-launcher.exe` 放入便携 Electron 包的 `resources/launcher/`，在实际桌面进程中启动 Demo，核对菜单、加载、当局快照、过期、退局和不同 ID 的下一局。成功后从该次 Actions 运行的 `ra3-agent-windows-x64` 下载 `RA3-Agent.zip` 及 SHA-256。解压后启动 `RA3-Agent.exe`。项目编译需要在 PATH 安装 Node.js 22.12+ 与 npm。

运行 S06 时启用录制。出现采集异常可从「实机诊断」导出 JSON，并记录同一时间的游戏画面。测试包和诊断配合使用，Windows 游戏验收仍按上文 R01 记录。

## R04 生成和核验独立项目包

在仓库根目录执行，先用 `npm --prefix framework ci` 安装依赖。使用新的输出路径，系统需有 tar。压缩包内包含项目源码、含离线命令的 SDK、编译器、本地依赖锁、场景、SDK 文档和使用指南。

```sh
npm --prefix framework run pack:offline -- ../artifacts/allied-baseline.tar.gz
(cd artifacts && shasum -a 256 -c allied-baseline.tar.gz.sha256)
destination=$(mktemp -d)
tar -xzf artifacts/allied-baseline.tar.gz -C "$destination"
cd "$destination/allied-baseline"
npm ci --offline --no-audit --no-fund
npm run check
npm test
npm run benchmark -- benchmarks/smoke.json --report results
npm run replay -- results/candidate-recovery-20261213.jsonl
```

- [SDK 参考与教程](../../framework/sdk/README.md) · [工作台、迁移与回退](../../apps/README.md#workbench) · [调试、场景与报告](../../benchmarks/README.md) · [架构](../../ARCHITECTURE.md#离线工作台)
- 如果输出目录已存在，改用新目录并保留旧结果。离线安装缺包时，先核对摘要、vendor 与锁文件。Bot 未达标时按 games.jsonl 的 name 和 seed 单局复现。检查未触发事件、恢复帧、资源和队列。回放报错时按行号检查 JSONL 是否截断。
- 两种包根目录均包含 `Guide.md` 和 `SDK.md`。用 `node scripts/distribution-docs.mjs --check <解压后的包根目录>` 核对链接与锚点。Windows 包根目录的 `allied-baseline.cjs` 内含 SDK，可以直接选择脚本。
- [修复版 `b817bbd`](verification.md#rc-recovery) 已按指南复测 D06、包版本、兼容边界和旧包回退。[R05 复核结论](verification.md#r05-slope)记录同一订单三拒后换址、训练改选出兵和[原生验证范围](verification.md#r05-native-scope)。候选包仅供本地验收，未发布 npm 包或远程 Release。
