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

默认策略 `allied-baseline` 组合了防守、侦察、开局和补员。要运行精简的步兵警戒策略，在 Bridge 已启动时用下列命令打开桌面端，进入对局后选择「自动指挥」。警戒任务会让可控的空闲步兵原地固守，执行记录可在命令历史中查看。[框架扩展说明](../ARCHITECTURE.md#接入策略和任务)

```sh
npm --prefix apps/desktop start -- --agent-strategy=allied-sentry
```

演示循环依次经过菜单、载入、对局、快照过期，再返回菜单。启动后也可以用 curl 检查接口。

```sh
curl -i http://127.0.0.1:38133/v1/status
curl -i http://127.0.0.1:38133/v1/snapshot
```

进入演示对局后，在「我 → 建筑」点击任一新兵训练营可展开生产面板。两座训练营各有独立的队列，可训练单位，并暂停、继续或取消当前项目。原生单机遭遇战的生产选项以当前建筑面板为准。

在演示对局的「我 → 单位」展开类别，点具体单位的「操作」，可以沿世界坐标 X 或 Y 轴移动 100、设置战斗姿态，或切换维和步兵等单位的武器模式。

### 单位和建筑头像

单位、建筑、地图建筑和生产队列使用桌面项目 `assets/unit-portraits/` 和 `assets/building-portraits/` 中的头像。升阳纳米核心与对应建筑共用同一张图片。玩家标签使用 `assets/faction-icons/` 中的阵营图标。构建会使用仓库里的 PNG 文件。

如需重新导入，在仓库根目录用 Python 3.10 或以上版本运行以下命令，把 `游戏安装目录` 替换为 Steam 中「管理 → 浏览本地文件」打开的目录。

```powershell
python -m pip install Pillow
python apps/desktop/scripts/import-unit-portraits.py --buildings '游戏安装目录'
npm --prefix apps/desktop run build
```

导入器读取 `Data/WBStatic.big`。信息中心和中立防御碉堡分别使用原版盟军科技建筑和中立驻军建筑图标。缺少图片时会显示占位图标。

### 小队指挥

进入演示对局后，在「对局概览 → 小队指挥」选择「仅观察」可以查看小队状态和计划动作。「自动指挥」会让最多三名盟军维和步兵或标枪兵集结并固守。观察到位置或姿态变化后，界面显示命令已确认。通过单位面板手动指挥某一成员时，Agent 会在本次运行中交还该单位。点「暂停」停止新发令，随后重新启动可以重新编队。

打开「自动补员」，然后选择「仅观察」可预览训练意图，选择「自动指挥」可实际排产。目标是维和步兵和标枪导弹兵各三名，人数包含在训单位。可在建筑页核对训练队列，或手动接管训练营。关闭「自动补员」或暂停指挥后停止提交新训练，已入队的单位由游戏继续生产。若界面提示训练结果未确认，先在建筑页观察队列，再重新开启补员。

点「近程侦察」安排一圈巡逻。Agent 优先选择可用的盟军警犬，其次选择防守小队之外的维和步兵或标枪兵。缺少空闲单位时会等待。界面显示路点进度和返回状态。点「停止侦察」或手动指挥该单位可交还控制权。

快照过期时，Agent 等待新快照。返回菜单或切换对局后，Agent 恢复为暂停，下一局需重新启动。[设计和实施计划](../ARCHITECTURE.md#typescript-agent)

### 外部示例的小队

在仓库根目录运行 `npm.cmd run build` 构建示例。打开「机器人管理」，通过「选择脚本」加载 `examples/allied-baseline/dist/bot.cjs`。这是外部 SDK 示例，与下面的内置「发起进攻」分开运行。使用演示时先看观察日志中的 `defense`、`assault`、`scout` 分组。切到自动指挥后，在名册和命令历史中核对队员、训练、移动和姿态。

实机仅用于授权的盟军单机局，确保只有一个宿主发令。正常出生后核对空闲建造场，或已识别并提供原地展开能力的基地车。自动指挥会持续花费本局资金。开局后，突击队先集结，基地受威胁时协防，威胁解除且达到出发条件后推进。原生由游戏选择交战对象。暂停会停止新增指令，已提交的操作仍可能生效。记录自然胜负请以游戏结算为准。详见 [SDK 小队指南](../packages/sdk/README.md#小队与策略)。

### 盟军进攻

按默认方式启动桌面端。进入对局后，在「对局概览 → 小队指挥」点「发起进攻」。点「停止进攻」后，Agent 恢复该局原策略并进入暂停。进攻期间，原策略的开局和补员设置会保留。

亦可从命令行直接选中进攻策略。

```sh
npm --prefix apps/desktop start -- --agent-strategy=allied-assault
```

策略编成 3 名维和步兵、2 名标枪导弹兵和 2 条警犬，缺员时使用已有的训练营补齐。满编后先集结，再向可见敌军推进。警犬攻击步兵，遇到装甲目标时跟随步兵。队员和指令可在小队名册与命令历史中查看。

`--demo` 提供完整七单位编制，可直接验证攻击命令与敌军掉血。Windows Steam TUC 1.12 单机遭遇战使用现有的侵略姿态和单位移动。进入交战范围后由游戏选择攻击对象并开火。

### 盟军开局

使用外部 Bot 时，可在「机器人管理」点「选择脚本」打开 `examples/allied-baseline/dist/bot.cjs`，让 Bot 自动选址并完成盟军开局。需使用提供地图矿点的新版 Launcher 和 Bridge，详见[地图与自动建造](../packages/sdk/README.md#地图与自动建造)。开局后 Bot 会继续扩张和补员，在运行日志中查看 `economy` 状态。`waiting_for_reserve` 表示支付后会低于预留余额，收入恢复后自动继续。目标和预留可在[示例源码](../examples/allied-baseline/src/bot.ts)中修改，见[经济与持续生产](../packages/sdk/README.md#经济与持续生产)。

以下为内置策略的手填坐标入口。在 Windows 原生盟军单机遭遇战中展开建造场后，「对局概览 → 小队指挥」会提供「盟军开局」。选择建造场，为发电厂、新兵训练营和矿石精炼厂填写游戏世界坐标，再启用计划。「仅观察」展示当前步骤，「自动指挥」在建好后提交放置，看到建筑实际落地才推进。请按地图选取可用建筑用地，精炼厂需要有效的矿点位置。手动接管建造场或选择「结束开局计划」会停止提交该计划的新指令。

普通演示支持训练和小队指挥。开局建造的实际落地和地形限制需要在 Windows Steam TUC 1.12 单机遭遇战验证。

```sh
npm --prefix apps/desktop run test:agent
```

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

生产面板会将尚未满足科技前置条件的项目置灰，并显示解锁条件。「已选协议」会显示已经解锁的协议。原生模式下，释放主动协议需要填写游戏内协议按钮的客户区坐标，发送后在 3 秒内切回游戏。需要指定目标时，在游戏内完成选点。冷却和施放结果以游戏为准。

驻军或载具内的步兵可从单位操作面板撤出。若识别到支持直接卸载的本方建筑或载具，直接向该容器下达卸载命令。其他情况请填写驻军建筑或载具和撤出按钮的客户区坐标，发送后在 3 秒内切回游戏。演示模式可直接试用释放和撤出。

后台移动适用于 Steam 1.12 单机遭遇战。在 Electron 的「我 → 单位」展开类别，点目标单位那一行的「操作」，再选方向。左、右改变地图 X 坐标，上、下改变地图 Y 坐标，每次移动的目标与当前位置相差 100。Rust Launcher 核对对局和单位归属，由游戏模拟线程执行移动指令，游戏窗口可以留在后台。游戏未推进模拟时，指令会过期并提示移动未确认。

向 `http://127.0.0.1:38133` 发送 JSON，`matchId` 取自 `/v1/status`。攻击、技能和生产指令要求 RA3 处于前台并使用默认鼠标设置。这些指令的坐标使用游戏窗口**客户区左上角为原点的物理像素**。`button` 指选中单位或建筑后游戏内按钮的位置，应按当前镜头、分辨率和界面取值。

| 接口 | 请求示例 |
| --- | --- |
| `POST /v1/move` | `{"matchId":"b776aece-85bd-40af-8943-3340bfa2f080","unitMove":{"unitId":123,"direction":"right"}}`，`unitId` 取自新鲜快照中己方单位的 `nativeId` |
| `POST /v1/command` | `{"matchId":"b776aece-85bd-40af-8943-3340bfa2f080","unit":{"x":320,"y":240},"action":{"type":"attack","target":{"x":500,"y":340}}}` |
| `POST /v1/build` | `{"matchId":"b776aece-85bd-40af-8943-3340bfa2f080","producer":{"x":360,"y":260},"action":{"type":"train","button":{"x":1050,"y":400}}}` |

`attack` 左键选单位后右键目标。`use_ability` 选单位后左键技能按钮，定点技能额外传 `target`。`train`、`queue_structure`、`research_upgrade` 选中生产者后点击相应按钮。`place_structure` 点击建筑按钮并点选 `target`，例如盟军完工后放置，或苏联开始施工前选址。帝国纳米核心用 `train` 生产，随后可用 `/v1/move` 移动，用 `use_ability` 展开。

移动返回 `204` 表示游戏模拟线程已调用移动例程，可以通过快照查看实际走位。其他指令返回 `204` 表示点击已交给 Windows。如果过程被打断，错误响应的 `clicksSent` 表示已经完成的点击数。`--demo` 和非 Windows 原生模式返回 `501`。[完整请求和响应定义](../contracts/openapi.yaml)
