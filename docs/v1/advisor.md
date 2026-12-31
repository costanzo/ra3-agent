# V1.2 多模型战局参谋

[当前交接](README.md) · [任务与验收](plan.md#advisor) · [九局调用量测算](verification.md#llm00)

2026-12-21，桌面新增[模型问答](verification.md#llm09)，沿用 [Responses API 默认协议](verification.md#llm08)。参谋只读，无需运行 Bot。实时分析和提问只使用当前选中的一个端点，录制对照可比较两个模型。V1.2 是功能里程碑，内测发布和 SDK 包版本保持不变。

## 桌面使用

1. 对局中，在右下角「战局参谋」直接选择已保存的模型或「关闭」。关闭后只保留选择栏，编组操作仍可用。首次使用默认关闭，重启时恢复上次生效的选择。参谋不控制游戏，Bot 与人工操作照常使用。
2. 在「设置 → 战局参谋」点「添加模型」，选择服务商和[内置模型 ID](../../apps/desktop/src/renderer/lib/advisor-models.ts)，填写 API 密钥。OpenAI 使用 Responses API，DeepSeek 使用 Chat Completions，Claude 使用 Anthropic Messages。预设自动填写协议和地址。本地接口及其他服务或模型请选择「自定义」，指定协议、完整 POST 地址和模型 ID。桌面统一要求 JSON，Anthropic Messages 用 JSON Schema 约束回答。
3. **保存并启用后将向所选端点发送战局摘要，提问时还会发送本次问题，可能产生费用。** 远程端点要求 HTTPS 和密钥，本机回环可用 HTTP 和免鉴权服务。密钥由 Electron 主进程调用系统安全存储加密，保存在[用户目录](../../apps/README.md#home)的 `config/advisor.json`。如果系统无法解密凭据，或修改了协议或地址，需要重新填写密钥。在设置页可先选中配置再点「启用模型」。对局内选择后立即切换，不能修改参数。重启后仍会沿用该模型。未加入的后台演示不触发分析。
4. 在「对局」页查看地图旁的提醒。展开「战局摘要」查看本地观测，点「立即分析」可手动触发。自动分析从首份有效快照起计时，满 60 秒或矿区持续受压时请求。两轮间隔至少 10 秒。每局限制 40 次请求和 100,000 token 预算，缺用量时按估算扣减。每轮限时 8 秒，临时故障最多重试一次，不转投其他端点。模型建议最长展示 30 秒，依据失效时提前移除。
5. 启用模型后，在输入框提交问题或点快捷问题。每次独立回答，最多输入 500 字，不附带以往对话。提问和分析共用冷却、预算和超时限制。同局连续观测期间，依据变化或来源帧满 30 秒时，已通过校验的回答会标为「历史回答」，保留原文和当时的依据。若战况在等待回复时就已变化，回答到达时即带有该标记。失败时保留具体错误。「当前任务」等编组查询和明确的手动指令始终在本地处理，模型回答不会触发指令。
6. 展开建议或回答可查依据和来源帧。「战局摘要 → 导出本局分析」保存本次连续观察期间的有效分析建议、来源、耗时与版本，文件需使用新名称。问答不写入分析导出或游戏录制。若需复核，先导出再切换模型或退出。过期、断线、切局和关闭时清空有效结果与本段分析记录。

**升级已有配置。** 旧版「仅本地提醒」与未保存选择的配置升级后保持关闭。已有的本地服务按「自定义」保留。协议、地址和模型 ID 与预设完全匹配时，编辑页自动选中该预设。其余配置按「自定义」保留。删除正在使用的模型后恢复关闭，密钥无法解密时保留配置并提示修复。

## 录制评测

在仓库根目录完成 `npm.cmd --prefix framework run build` 后运行。评测参数中的相对路径从 `framework/` 解析。每次选择尚不存在的报告目录，省略 `--report` 时默认在用户目录的 `reports` 下新建。以下前两条命令无需密钥或网络。

```powershell
npm.cmd --prefix framework run advisor:eval -- --file path/to/native.jsonl --at 90 --report ../artifacts/advisor-single
npm.cmd --prefix framework run advisor:eval -- --r05 ../artifacts --mock --report ../artifacts/advisor-mock
```

`--file` 可重复，`--at` 为相对首帧的采样秒数。省略则取下文三个时点。`--r05 ../artifacts` 依赖本机九局原始录制，不包含在仓库和预览包。可加 `--group dev` 或 `--group holdout` 分组运行。默认只计算规则，`--mock` 生成两组模拟回答。

真实对照需显式指定 `--live` 和两个配置文件。`protocol` 省略时默认为 `responses`，客户端按配置的完整地址发送请求。下例需替换模型 ID。第二份若使用 DeepSeek，填写 `chat-completions` 和 `https://api.deepseek.com/chat/completions`。使用 Claude 时填写 `anthropic` 和 `https://api.anthropic.com/v1/messages`，选择 `text` 或已验证的 `schema`。

```json
{
  "protocol": "responses",
  "endpoint": "https://api.openai.com/v1/responses",
  "model": "YOUR_MODEL_ID",
  "output": "json"
}
```

HTTPS 密钥仅由当次评测进程按顺序读取环境变量 `RA3_ADVISOR_KEY_1` 和 `RA3_ADVISOR_KEY_2`。不要在配置中写密钥。可选 `price` 对象包括 `currency`（三位大写货币代码）、`inputPerMillion` 和 `outputPerMillion`（各自每百万 token 的单价）。价格或用量缺失时费用为未知。

```powershell
npm.cmd --prefix framework run advisor:eval -- --r05 ../artifacts --live --model ../a.json --model ../b.json --report ../artifacts/advisor-pair
npm.cmd --prefix framework run advisor:eval -- --grade ../artifacts/advisor-pair
```

第一条会发送选定时点的摘要。先盲审 `review.json`，为每个有效回答填写事实准确、优先级合适、可执行、误报、重复、严重错误六个布尔值，以及 `versusRules`（`better`、`same`、`worse`）和原因 `reason`。第二条本地读取评分与 `report.json` 解盲。报告含规则与提示词版本、延迟、过期率、失败原因和用量。只有实连的完整 27 个时点及 9 个保留样本才计算达标标记。

<a id="boundary"></a>
## 公共适配层与战局分析的边界

| 位置 | 负责 | 验收方式 |
| --- | --- | --- |
| `framework/llm` | 通用消息、模型配置、能力声明、协议转换、取消、错误和用量归一 | 用与游戏无关的消息跑同一套契约测试。包不依赖 RA3、Electron 或 Bot |
| `framework/advisor` | 只读事实、事件、短期记忆、提示词、调度、证据与时效校验 | 注入任意 `LlmClient`，相同观测生成相同事实，输出格式按能力选择。不得按厂商分支或取得发令接口 |
| 录制评测入口 | 顺序读 JSONL、固定评测样本、比较规则与模型、导出脱敏报告 | 无密钥、无网络也能完成本地回归。实连评测单独启用 |
| Electron 宿主 | 管理配置与凭据、接收实时帧、隔离分析任务、通过受限 IPC 显示建议 | 不等待推理，不把密钥、原始响应或任意请求能力交给 Bot 和渲染进程 |

仓库共享两个私有 TypeScript workspace。入口见[公共客户端](../../framework/llm/src/index.ts)、[战局事实](../../framework/advisor/src/facts.ts)、[实时调度](../../framework/advisor/src/session.ts)、[评测](../../framework/advisor/eval/advisor-eval-run.ts)和[桌面宿主](../../apps/desktop/src/main/advisor-host.ts)。SDK、Bot API 和 Bridge HTTP 契约保持兼容。

### 以协议为单位复用适配器

配置保留 ID、协议、端点、模型、输出模式与可选加密凭据。宿主选定档案，创建绑定该配置的客户端。一个协议可对应多个服务商，每个服务商可配置多个模型。桌面固定使用 JSON，独立录制评测仍可配置输出模式。

| 目标 | 首期验证内容 |
| --- | --- |
| [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) | 默认协议。每次独立发送 `input`、`max_output_tokens` 和 `store: false`，结构化输出通过 `text.format` 指定。仅从最终消息提取文本，忽略推理和进度消息，拒答和未完成结果不展示。未使用 `previous_response_id` |
| Chat Completions | 首选 DeepSeek 做实连。用第二套兼容端点配置验证只改配置即可切换。OpenAI、通义千问或本地兼容服务可逐个联测 |
| Anthropic Messages | 首选 Claude 做第二个实连对象。用独立适配器转换系统消息、内容块、停止原因和用量，验证跨协议复用 |
| 测试替身 | 固定输出、延迟、限流、拒绝、截断、非法 JSON 和迟到响应。仅用于回归 |

新增兼容端点先跑配置和响应测试。新增协议只增加适配器、注册项和测试。支持清单记录实际端点、模型 ID、验证日期及能力，区分模拟通过、实连通过和待验证。首期保留扩展点，流式输出和工具调用另行验收。

最小调用接口见[公共契约](../../framework/llm/src/contracts.ts)。

```ts
type Message = { role: 'system' | 'user' | 'assistant'; text: string }
type Output = { kind: 'text' } | { kind: 'json' } | { kind: 'schema'; schema: object }

interface LlmClient {
  readonly outputs: readonly Output['kind'][]
  generate(request: {
    messages: readonly Message[]
    output: Output
    maxOutputTokens: number
  }, signal: AbortSignal): Promise<{
    text: string
    model: string
    finish: 'stop' | 'length' | 'refused' | 'other'
    usage?: { inputTokens?: number; outputTokens?: number }
  }>
}
```

- 参谋按能力选择 JSON Schema、JSON 或带格式要求的文本。各路径都在本地校验同一份建议结构。截断、拒绝、无效引用和解析失败不展示，保留本地告警。
- 公共层区分鉴权、参数或能力不支持、限流、服务不可用、超时、取消和响应格式错误。保留可用的重试等待时间。首轮评测不重试，实时请求只在有效期和预算内对暂时错误重试至多一次。禁止静默切换服务商。
- 首次使用默认关闭远程调用，之后按已保存的选择恢复。启用前显示数据范围与目标服务，远程使用 HTTPS，本地服务可显式选择回环地址。凭据绑定端点，切换地址需重新绑定。桌面由主进程安全存储，评测进程单独取密钥。[Bot 子进程](../../framework/runtime/src/bot/process.ts)会继承环境变量，须隔离凭据并测试日志、诊断、录制、IPC 和子进程环境。

<a id="data"></a>
## 战局数据与实时响应

1. **录制输入。** 按 [Recording](../../framework/runtime/src/bot/protocol.ts) 顺序读取 SDK Snapshot，复用 [World](../../framework/sdk/src/world.ts) 和 [WorldDiffer](../../framework/sdk/src/events.ts)。[Bot 回放](../../framework/runtime/src/bot/replay.ts)会启动 Bot，回调也不含完整快照，参谋评测需独立读取。按[现有 worker](../../framework/runtime/src/bot/worker.ts)恢复同局地形，跳过失效决策，重建差分基线，隔离不同对局。
2. **实时输入。** 在[主进程](../../apps/desktop/src/main/index.ts)的 `readFrame` 之后旁路订阅。实时 Frame 与录制 Snapshot [分属两层](world-data.md)，分别映射到同一份只读事实，用配对样本核对一致性。人工游戏且未启动 Bot 时也能分析，缺少的 Bot 任务、预算和回执标为未知。
3. **本地计算。** 保留最近 30 秒资金、队列、电力、兵力与受损趋势。按建造场、精炼厂和生产建筑统计附近可见敌军。区分当前观测、上次可见时间、推测和未知。沿用[可见性过滤](../../framework/runtime/src/adapters/bridge-adapter.ts)，避免把离开视野当成阵亡。自动和手动分析只外发摘要和短证据编号，排除整份录制、地图高程数据、玩家名、路径和日志。模型提问另附本次问题原文，请勿输入密钥等敏感信息。
4. **建议输出。** 最多三条，每条含优先级、判断、建议、证据编号和失效条件。宿主附加对局、来源帧、时间和配置版本，限制有效期。只接受本次请求提供的证据。模型不能发令。将建议与原始快照分开记录，保留模型、提示词和规则版本以便复查。
5. **调度与失效。** 紧急风险先由本地规则即时提示。模型候选策略为 60 秒定时、持续受压提前触发、两次请求至少间隔 10 秒。冷却期只保留最新仍成立的风险。每局最多一个在途请求，设置超时和每局请求、token 上限。返回时核对最新帧是否新鲜、同局、证据仍成立且未超期，允许正常推进到新帧。断线、快照过期、关闭、切换模型及切局时取消并拒收迟到结果。退局清空本局记忆。

<a id="evaluation"></a>
## 怎么判断接入是否值得

先用本地规则生成同一时点的风险提示，再比较两种模型。每局取采样经过 90 秒、240 秒的第一帧及首次矿区持续受压帧。[九局共 27 个时点](verification.md#llm-samples)，两模型首轮共 **54 次请求**。冻结样本、事实、提示词、输出上限和评分表。模型只见截止该帧的资料，后续损失和结算仅供复核。按整局分组，先跑每张图前两局的 18 个时点，再用第三局的 9 个时点独立复核。调试中若改动提示词，另计重跑次数，分版本报告。

| 评估项 | 首轮建议判据 |
| --- | --- |
| 可靠性 | 每模型至少 26/27 次在截止前返回结构有效、证据可定位的建议或明确无建议。失败计入分母。误展示过期、跨局、隐藏情报和无效引用均为 0 |
| 实用性 | 隐去模型名，人工逐条核对事实、优先级和可执行性。单列无风险时误报和重复建议。在 9 个保留时点逐例比较与本地规则相比更好、持平或更差的原因 |
| 时效 | 记录请求至校验完成的 P50/P95、超时率和过期率。按采样时间模拟返回时的战局，报告距受损建筑消失等关键事件还剩多少秒。首轮超时预算暂定 8 秒 |
| 费用 | 每模型报告调用量、输入输出 token、失败及重试。按对应服务当期分项单价计算样本费用。未返回用量标未知，不填零。按[九局模拟](verification.md#llm00)，平均每局约 12 次分析，可用实测平均单次费用乘以 12 初估实时成本 |

**进入实时开发的建议条件**是至少一个模型通过可靠性检查，在保留样本中优于规则的次数多于劣于规则的次数，且没有误导玩家的严重事实错误。两种协议的实连结果分别记录。若建议只是复述告警，先改事实摘要和提示词。九局均来自同版盟军战败记录，结论只用于筛选方案，胜率提升需要独立对照。

<a id="estimate"></a>
## LLM00 初始工程量估算与范围

按一名熟悉仓库的开发者估算，含编码、测试和文档，假设端点和凭据可用。外部服务开通、等待实机和反复策略调优另计。

| 工作 | 人日 | 最容易影响工期的因素 |
| --- | ---: | --- |
| LLM01 公共契约、配置、测试替身与构建 | 1–2 | 包边界、错误和取消语义 |
| LLM02 两种协议及契约测试 | 2–3 | 结构化输出、鉴权和用量差异 |
| LLM03 录制读取、事实摘要和本地规则 | 2–3 | 缺失观测、地形复用、时序隔离 |
| LLM04 两模型对照和人工复核 | 2–3 | 样本标注、事实核验、限流和可复现性 |
| LLM05 实时输入、独立调度和失效处理 | 2–3 | 两类输入一致性、迟到响应 |
| LLM06 Electron 配置、凭据和建议展示 | 2–3 | 进程隔离、打包、故障恢复 |
| LLM07 回归、演示与 Windows 只读验证 | 1–2 | 模型延迟与实际战局变化 |

**公共层 3–5 人日，含录制评测累计 7–11 人日，含实时桌面版累计 12–19 人日。** 已兼容协议每加一个端点预计另需 0.5–1 人日联测，新协议约 1–3 人日。下一阶段再评估只读工具、多轮问答、知识库、长期记忆和整局复盘。自动执行和战略接管独立立项。
