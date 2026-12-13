# V1.0 验收与交付准备

[当前交接](README.md) · [执行清单](plan.md#release) · [验证记录](verification.md#offline-bench)

2026-12-13。已完成 macOS 离线预检、[Windows 本地验包](verification.md#windows-package)和[实机双矿短测](verification.md#ore-check)。SDK 与 Runner 包版本 0.1.0，Bot API v1。V0.5 缺少修复后从正常出生到自然结算、退局回调及下一局隔离的联合证据，以下为发布前检查和拟定的实机矩阵。

## R01 验收口径

| 项目 | 范围 |
| --- | --- |
| 交付对象 | 独立 TypeScript 项目，只使用公开 SDK 的外部 allied-baseline。相同源码、依赖和构建产物运行全部实机局 |
| 原生环境 | Windows Steam TUC 1.12，已验证的构建指纹 `014c-50185c01-00950000-000d3ccd`，盟军单机遭遇战。仅在已授权的单机局使用自动指挥 |
| 选图草案 | 第一张 `map_mp_2_rao1` 已有开局证据，第二张 `map_mp_4_feasel5` 已有只读地图证据。第三张选择不同布局的官方陆地地图，待实际读取名称、出生点和矿位后冻结 |
| 对手与出生位草案 | 每局一名固定普通难度电脑对手，起始资金 10000。同一张地图连续三局，至少两个不同出生位。记录实际对手阵营、难度、地图 ID 和基地坐标。地图、难度和覆盖要求须在矩阵开始前确认 |
| 通过标准 | 同一候选版本共三张地图各连续三局。每局从正常出生到游戏自然结算，有开局、运营、生产和小队活动证据。允许胜或负。授权后无需填坐标、手动补单或临时接管 |
| 终局与隔离 | 保存结算画面作为胜负依据。核对 match_end、onGameEnd、onEnd 和名册清理，下一局是新实例。断线、进程退出、人工退局和无响应不计完成局。原生 result 仍为 unknown |
| 能力边界 | 仅要求盟军首版范围。原生无可靠通行网格、指定目标攻击和胜负信号。能力以快照为准。其他阵营只回归现有观测范围，不验收全阵营运营或在线对战 |

冻结前记录 Git 提交、两份 package-lock.json 与 Cargo.lock 的摘要、游戏构建、Launcher、Bridge、项目包及脚本 SHA-256。每局按[实机记录表](verification.md#单局记录模板)留存输入、回执、异常、耗时和内存。修复后重新运行受影响的矩阵并保留旧结果，不能把不同版本拼成连续成功。

## R02 独立项目和兼容性

| 检查项 | 验证方式 |
| --- | --- |
| 五个模板 | 运行工作台测试，在仓库外新目录使用交付包安装和编译，检查 SDK 公共导入，无 Runtime 私有导入 |
| 旧版 Bot 与录制 | 只实现 onStep 的 v1 Bot 读取不含 roster 和 arbitration 的录制。无调度数据时不生成一致性结论 |
| 版本不符 | 加载 apiVersion 99 时由 worker 报错。迁移时重建模板、迁移自己的源码，并在观察模式验证 |
| 独立运行 | 解压项目后按[离线指南](../../benchmarks/README.md)运行 npm ci、构建、批量测试和回放。无需 Electron 或 Bridge |

## R03 自动化

[离线 CI](../../.github/workflows/offline.yml)覆盖 pull request、main 推送和手动运行。依次检查 Rust、框架测试、Electron 构建、Agent、离线交付包、120 局压力测试。手动选择 soak 时追加三局各 100000 帧。工作流不下载 Electron 可执行文件。实际窗口、Demo 循环和 Windows 实机矩阵分别留证。CI 产物保留 14 天，正式验收证据需另行归档。

离线门槛为候选全部达标、无运行或清理异常、计划事件全部恢复。延迟按同一台机器、相同输入和同一 Node 版本比较。分开观察进程 RSS 与垃圾回收后的堆占用。加速模拟时长不能替代实机长时间运行。

### Windows 测试包

[Windows CI](../../.github/workflows/windows.yml)以 Windows x64 Runner 构建和测试 Launcher、Bridge、SDK 与桌面端。它将相邻的 Launcher 和 Bridge 放入便携 Electron 包，在实际桌面进程中启动 Demo，核对菜单、加载、当局快照、过期、退局和不同 ID 的下一局。成功后从该次 Actions 运行的 `ra3-agent-windows-x64` 下载 `RA3-Agent.zip` 及 SHA-256。解压后启动 `RA3-Agent.exe`。项目编译需要在 PATH 安装 Node.js 22.12+ 与 npm。

运行 S06 时启用录制。出现采集异常可从「实机诊断」导出 JSON，并记录同一时间的游戏画面。测试包和诊断配合使用，Windows 游戏验收仍按上文 R01 记录。

## R04 生成和核验独立项目包

从已完成根目录 npm ci 的仓库执行。使用新的输出路径，系统需有 tar。压缩包内包含项目源码、SDK、Runner、编译器、本地依赖锁、场景、SDK 文档和使用指南。

```sh
npm run pack:offline -- artifacts/allied-baseline.tar.gz
(cd artifacts && shasum -a 256 -c allied-baseline.tar.gz.sha256)
destination=$(mktemp -d)
tar -xzf artifacts/allied-baseline.tar.gz -C "$destination"
cd "$destination/allied-baseline"
npm ci --offline --no-audit --no-fund
npm run build
npm start -- --benchmark benchmarks/smoke.json --report results
npm start -- --replay results/candidate-recovery-20261213.jsonl
```

- [SDK 参考与教程](../../packages/sdk/README.md) · [工作台、迁移与回退](../../apps/README.md#workbench) · [调试、场景与报告](../../benchmarks/README.md) · [架构](../../ARCHITECTURE.md#离线工作台)
- 如果输出目录已存在，改用新目录并保留旧结果。离线安装缺包时，先核对摘要、vendor 与锁文件。Bot 未达标时按 games.jsonl 的 name 和 seed 单局复现。检查未触发事件、恢复帧、资源和队列。回放报错时按行号检查 JSONL 是否截断。
- 本轮变更增加合成地图、按种子重复、事件恢复、性能报告、版本对比和独立项目打包。保留原有 `--simulate` 与 `--faults`，未修改 HTTP 字段。
- 发布前仍要在冻结的候选提交上重走 D06，确认包版本、变更记录、兼容边界和回退流程。原生验收完成后按 R05 逐条复核。当前没有发布 npm 包、安装应用或创建远程 Release。
