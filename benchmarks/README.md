# Bot 离线回归

使用 Node.js 22.12 或更高版本与 npm。测试在本地加速运行，无需 Electron、Launcher 或游戏。每局启动独立的 Bot 子进程，使用公开 SDK 的快照、行为和调度逻辑。只运行可信的 Bot，工作进程会执行本地代码。

在已安装依赖的项目中运行 `npm exec --offline -- ra3-bot --print-home` 查看用户目录。默认使用 `~/.ra3-agent`，可通过环境变量 `RA3_AGENT_HOME` 指定绝对路径。批量测试省略 `--report` 时在用户目录的 `reports` 下新建报告目录。`--simulate` 省略文件名时在 `recordings` 下创建新文件。显式指定的路径继续生效。

在 Windows PowerShell 中请用 `npm.cmd` 执行以下命令，确保 `--report`、`--compare` 等参数传给脚本。

## 从独立项目开始

解压后进入 `allied-baseline` 目录。项目随附含离线测试命令的 SDK、编译器和锁文件。先验证能在断网环境中完成一轮。

```sh
npm ci --offline --no-audit --no-fund
npm run build
npm run benchmark -- benchmarks/smoke.json --report results
npm run replay -- results/candidate-recovery-20261213.jsonl
```

修改 `src/bot.ts` 后重新构建。报告目录必须是新路径。只需观察运行数据时使用 `--replay`，该选项按录制中的历史回执重新计算。做版本对比时，保留上一个项目及其依赖，指定已编译的入口。两份策略使用相同的场景和种子，各自的决策会改变各自的后续局面。

```sh
npm run benchmark -- benchmarks/stress.json --report comparison --compare ../previous/dist/bot.js
```

## 从框架仓库开始

在仓库根目录安装并构建一次，修改框架或示例后重新构建。`npm --prefix framework run bench` 默认运行外部示例 `framework/examples/allied-baseline/dist/bot.cjs`。

```sh
npm --prefix framework ci
npm --prefix framework run build
npm --prefix framework run bench -- --benchmark ../benchmarks/smoke.json --report ../artifacts/smoke
npm --prefix framework run bench -- --benchmark ../benchmarks/stress.json --report ../artifacts/stress
npm --prefix framework run bench -- --benchmark ../benchmarks/soak.json --report ../artifacts/soak
```

| 文件 | 规模 | 用途 |
| --- | --- | --- |
| smoke.json | 3 局 | 快速检查开局、资金压力和故障恢复，保留三局完整录制 |
| stress.json | 6 个场景各 20 局 | 三种合成地形、每图两个出生位、20 个种子，含连续损失和 3600 帧长局 |
| soak.json | 3 局各 100000 帧 | 观察长局内存趋势和多次跨局清理。程序加速执行，每帧代表 250 毫秒模拟时间 |
| infantry-rush.json | 2 局各 600 帧 | 盟军双兵营快攻的平地左侧、山脊右侧专项 |

<a id="rush"></a>
## 双兵营快攻

在仓库根目录构建后运行下列命令。报告目录应使用新路径。桌面端在「批量测试」中选择「双兵营快攻 · 2 局」。

```sh
node framework/sdk/dist/cli.cjs framework/examples/allied-infantry-rush/dist/bot.cjs --benchmark benchmarks/infantry-rush.json --report artifacts/rush-run
```

专用场景使用 `"objective": "infantry_rush"`、10000 初始资金、零采矿收入及 50 初始供电。每座兵营独立排队。每帧 250 毫秒，建造 40 帧，警犬训练 11 帧，其他步兵训练 23 帧。部队接近对方出生点 400 范围时可见静态建造场。结束时要求只放置两座兵营、余额为零、1 犬、20 维和与 16 标枪均在目标 250 范围内。移动指令即时到达，未模拟地形行军、伤害或敌军反击，达标不能证明实机获胜。

## 编写场景

复制预设 JSON，设置无符号 32 位整数 `seed`、重复次数 `repeat`、布尔值 `recordFirst`（默认关闭）和非空 `cases`。首轮使用给定种子，随后每轮加 1，超出 32 位后回绕。种子控制矿点位置，不会接管 Bot 内部的随机数或时钟。每个 Bot 总计上限 1000 局、200 万帧。每个场景包含下列字段。

| 字段 | 范围与含义 |
| --- | --- |
| name | 唯一名称，1–48 个字母、数字、下划线或连字符 |
| objective | 省略时检查双矿运营。设为 `infantry_rush` 时检查上述双兵营快攻 |
| map / spawn | 平地 plain、海岸 coast 或山脊 ridge。出生位 1 或 2 |
| credits / income | 初始资金 0–100000000。每座精炼厂每帧收入 0–100000，默认 125。开局总成本 3300，资金不足以完成首矿时可能无法恢复 |
| frames | 1–100000。运行到终帧才结算 |
| events | 可省略，最多 128 项。每项为 `{"at": 120, "kind": "cash"}`，从第 2 帧起按时间递增，避开断档，预留恢复帧 |

| kind | 触发与恢复条件 |
| --- | --- |
| cash | 清空现有资金，后续观测到正余额 |
| power | 移除所有发电厂，重建到原数量 |
| units | 移除最早加入的至多三个成员，补充至原数量 |
| refinery | 移除一座精炼厂，重建到原数量 |
| gap | 连续三帧没有观测，模拟时钟继续，下一帧重置事件基线和调度轮转 |
| timeout | 从指定帧起首次选中的动作生效，先返回未知回执，三帧后或恢复观测时交付同 ID 的迟到确认 |

## 判读结果

- 默认目标为最后一帧至少有两座精炼厂和五个单位。所有场景均要求完成对应目标、每个计划事件实际触发并恢复、子进程确认清理完成。缺少触发对象会记为未达标。没有敌军交战或游戏胜负判定，地图与资金规则均为测试数据。
- `report.md` 汇总达标率、异常、事件恢复和延迟。所有候选局均达标且对照无运行异常时退出码为 0。对照单纯未达标不阻止候选通过。出现运行异常会继续其余局，保留失败信息并最终返回非零。
- `games.jsonl` 每局追加一行，含种子、恢复帧、最终资源、决策摘要、错误与 RSS 采样。失败复现时将 `suite.json` 中的 seed 改为该局种子，repeat 设为 1，只保留对应场景并开启 recordFirst。使用同一版本和新报告目录重跑。
- `environment.json` 记录平台、Node、入口、宿主和 worker 哈希。入口哈希不覆盖所有外部依赖，版本对比请保留锁文件。`report.json` 保存配对结果。候选和对照交替先后运行。相同输入下比较候选顺序、动作、评分和选择结果的 SHA-256 摘要，忽略耗时与绘图。
- 决策耗时来自 worker，含事件、Manager 和行为，不含进程启动与 IPC。按实际决策帧统计，精度 0.1 ms。内存是首帧、每 25 帧和终帧的常驻集采样，保留峰值及每 5000 帧的趋势，单位为字节。采样可能错过瞬时峰值。连续增长需要结合堆分析复查。
- 独立项目回退时使用上一个压缩包，校验 SHA-256 后在新目录解压，按该版本的源码和配置离线安装、构建。不要覆盖现有项目。如果 npm 报离线缓存缺失，检查 vendor 是否完整、依赖是否被改为在线来源。
