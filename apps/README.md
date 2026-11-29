# RA3 Agent 首版

Rust 启动器加载同目录的 Bridge 动态库，在 `127.0.0.1:38133` 提供本地 HTTP。Electron 展示连接状态、游戏构建、资金、协议点和对局对象。[OpenAPI](../contracts/openapi.yaml)

## 跑演示

需要 Rust、Node.js 22.12 或更高版本和 npm。在仓库根目录构建并启动 Bridge。

```sh
cargo build --manifest-path apps/launcher/Cargo.toml --workspace
./apps/launcher/target/debug/ra3-agent-launcher --demo
```

Windows PowerShell 使用 `& .\apps\launcher\target\debug\ra3-agent-launcher.exe --demo` 启动。启动器和 Bridge 动态库来自同一次构建，放在同一目录。

另开一个终端，在仓库根目录构建并启动 Electron。

```sh
npm --prefix apps/desktop ci
npm --prefix apps/desktop run build
npm --prefix apps/desktop start
```

演示循环依次经过菜单、载入、对局、快照过期，再返回菜单。启动后也可以用 curl 检查接口。

```sh
curl -i http://127.0.0.1:38133/v1/status
curl -i http://127.0.0.1:38133/v1/snapshot
```

进入演示对局后，在「我 → 建筑」点击任一新兵训练营可展开生产面板。两座训练营各有独立的队列，可训练单位，并暂停、继续或取消当前项目。原生模式的建筑面板目前展示采集到的队列，按建筑实例控制实盘生产仍需接入。

在「我 → 单位」展开类别后，点具体单位的「操作」，可以沿世界坐标 X 或 Y 轴移动 100、设置战斗姿态，或切换维和步兵等单位的武器模式。单位操作在演示模式可用。

## Windows 原生检测

在 Windows 上通过 Steam 启动红色警戒 3 的 1.12 版本，再运行 RA3 Agent Launcher。若 Steam 默认启动 1.13，在游戏属性的启动选项中填入 `-runver 1.12`。Launcher 默认模式等同于 `--native`。

```powershell
& .\apps\launcher\target\debug\ra3-agent-launcher.exe --native
```

原生模式查找 Windows 上的 `ra3_1.12.game`，并在构建指纹和 SHA-256 均匹配 Steam TUC 1.12 时启用对局探测。进局后，`/v1/status` 返回 `in_match`、`matchId` 和 `localPlayerId`。成功采样后，`/v1/snapshot` 返回本地玩家名下已识别的单位总数，以及最多 100 条单位类型、名称和世界坐标。单位清单覆盖原版三阵营常规单位及部分变体。找到归属明确的资金对象时，状态和快照同时提供金额。资金暂无数据时，快照的 `player.credits` 为 `null`。

在 Windows 游戏中从菜单依次进入单机遭遇战、退出、重开，观察 `/v1/status`。进局时应返回本地玩家 ID，退局后应清空该 ID，重开后应出现新的 `matchId`。进局后可将状态中的资金与游戏界面核对。

组队时，在「对局概览」上方选择「我」或队友标签，即可切换资金、协议点和战况明细。明细区可切换单位、建筑和地图建筑。单位表显示血量和当前模式，涵盖三阵营的武器切换、形态转换、部署和步兵战车的载员武器。固定模式显示「常规」，读取不到时显示「—」。建筑表显示血量和可读取的生产队列。各玩家视图共用一份地图建筑快照，包含未占领的钻油塔、前线哨塔和车库等。接口在 `/v1/snapshot` 的 `allies` 中返回队友数据。

## 后台声音

在 Electron 顶栏点「后台声音」切换。开启后，切到其他窗口时继续播放游戏声音。关闭后，游戏在后台静音，切回时恢复。按钮旁显示游戏内部的失焦静音或淡入淡出状态。该开关适用于菜单和对局，作用于当前游戏进程。重启游戏后恢复默认。演示模式可以试用开关和状态显示。

`GET /sound` 返回后台声音设置、音频状态和当前 `sessionId`。向同一路径发送 `PUT` 和 JSON `{"sessionId":"从 GET /sound 取得的值","backgroundEnabled":true}` 即可开启。关闭时将 `backgroundEnabled` 设为 `false`。[接口定义](../contracts/openapi.yaml)

## 指挥和生产接口

原生对局中，在 Electron 的「我 → 单位」点「移动单位」，再切回游戏并保持镜头不动。把鼠标指向自己的单位按 `F8`，再指向目标落点按 `F9`。Launcher 会先左键选中单位，再右键发送移动。取点在 30 秒后自动取消。

在受支持的 Windows 原生对局中，把 RA3 保持在前台，并使用默认的鼠标控制。向 `http://127.0.0.1:38133` 发送 JSON，`matchId` 取自 `/v1/status`。坐标使用游戏窗口**客户区左上角为原点的物理像素**。`button` 指选中单位或建筑后游戏内按钮的位置，应按当前镜头、分辨率和界面取值。

| 接口 | 请求示例 |
| --- | --- |
| `POST /v1/command` | `{"matchId":"b776aece-85bd-40af-8943-3340bfa2f080","unit":{"x":320,"y":240},"action":{"type":"move","target":{"x":500,"y":340}}}` |
| `POST /v1/build` | `{"matchId":"b776aece-85bd-40af-8943-3340bfa2f080","producer":{"x":360,"y":260},"action":{"type":"train","button":{"x":1050,"y":400}}}` |

`move`、`attack` 左键选单位后右键目标。`use_ability` 选单位后左键技能按钮，定点技能额外传 `target`。`train`、`queue_structure`、`research_upgrade` 选中生产者后点击相应按钮。`place_structure` 点击建筑按钮并点选 `target`，例如盟军完工后放置，或苏联开始施工前选址。帝国纳米核心用 `train` 生产，随后用 `move` 和 `use_ability` 移动和展开。

`204` 表示点击已交给 Windows。游戏处理选中、命令是否合法、生产队列和扣款，可以通过游戏画面和快照确认实际结果。如果过程被打断，错误响应的 `clicksSent` 表示已经完成的点击数。`--demo` 和非 Windows 原生模式返回 `501`。 [完整请求和响应定义](../contracts/openapi.yaml)
