# Electron 中英文支持与扩展

[执行清单](plan.md#desktop-i18n) · [验证记录](verification.md#desktop-i18n) · [当前交接](README.md)

2026-12-31 制订。适用于桌面工作台、独立与一体化对战、复盘、应用提供的原生对话框和战局参谋。本版已实现简体中文和英文切换。Windows 游戏内一体化和真实模型的验证单列为 I18N06。

## 用户体验

所有用户首次使用双语版时跟随系统，包括从旧版升级的用户。手动选择后记住偏好，直到再次选择「跟随系统」。新生成的参谋回答与建议使用发起请求时的界面语言，历史内容保留原文。

| 位置 | 简体中文 | English |
| --- | --- | --- |
| 设置路径 | 设置 → 外观 → 界面语言 | Settings → Appearance → Language |
| 默认选项示例 | 跟随系统（简体中文） | System default (English) |
| 手动选择 | 简体中文、English | 简体中文、English |

在[外观页](../../apps/desktop/src/renderer/components/battle.tsx)的主题下方使用带标签的[语言选择框](../../apps/desktop/src/renderer/components/language-picker.tsx)。每种语言始终用自己的名称，选错后也能认出来。移除「关于」里写死的「界面语言 · 简体中文」。选择后自动保存，焦点和当前页签不变，无需重启。窄窗口允许控件换行，键盘可完成切换。

## 语言如何生效

1. **主进程统一读取偏好。** 在 [desktopHome](../../apps/desktop/src/main/app-home.ts) 初始化后读取 `config/settings.json` 的可选字段 `uiLanguage`。缺失或值无效按 `system` 处理。只在用户修改时通过 [ConfigFile](../../apps/desktop/src/main/config-file.ts) 合并写入，保留目录设置和未知字段。保存冲突或失败时保留原选择，提示如何恢复，损坏的文件不覆盖。
2. **只保存用户选择。** [语言清单](../../apps/desktop/src/i18n/languages.ts)定义语言代码、选项名称与系统匹配规则，语言代码也用于格式化。选择 `system` 时，在启动及重新选择该项时按 `app.getPreferredSystemLanguages()` 的顺序匹配。首版将中文及其地区变体映射到 `zh-CN`，英语及其地区变体映射到 `en-US`，均未命中时用英文。手动选择则直接使用保存的语言代码。
3. **首次渲染前确定语言。** 通过 [DesktopApi](../../apps/desktop/src/feed.ts) 与 [preload](../../apps/desktop/src/preload.ts) 仅暴露语言偏好的读取和设置方法。主进程校验来源及语言白名单，返回偏好和实际语言。[React 入口](../../apps/desktop/src/renderer/index.tsx) 初始化词典和 `html.lang` 后再渲染。切换时更新语言上下文与 `html.lang`，主进程后续弹窗和参谋同步使用新值。保持现有对局订阅，不以语言为 React 根组件的 key。
4. **词典随包离线可用。** 桌面端使用 `i18next` 和 `react-i18next`。[词典入口](../../apps/desktop/src/i18n/index.ts)注册离线资源。每种语言一个文件，按通用、工作台、对战、复盘、参谋和原生对话框组织键名，主进程和渲染进程按需静态导入，由 [esbuild](../../apps/desktop/scripts/build.mjs) 打包。用语义键、完整句子、具名参数和复数规则，按区域缓存 `Intl` 格式化器。缺译运行时回退英文，测试拦截缺键、占位符不匹配及复数缺项。

## 分批迁移

下表保留开发时的分批方案与验收范围。当前进度见[执行清单](plan.md#desktop-i18n)。

| 任务 | 实施重点 | 验收示例 |
| --- | --- | --- |
| I18N01 设置与基础能力 | 落实上面的偏好、IPC 和词典。现有中文演示用例在隔离配置里指定中文，默认行为另测。 | 系统为英文时首屏直接显示英文，手选中文重启仍为中文，恢复跟随后回到英文。旧配置中的路径不变。 |
| I18N02 工作台 | 迁移对战中心、机器人和批量测试、设置、对战记录、复盘控件、诊断与[文件和删除对话框](../../apps/desktop/src/main/bot-ipc.ts)。覆盖空状态、加载、错误、标题、占位符和无障碍名称。 | 英文导航沿用便携包的 Battle Center、Match History 等术语。删除一条和多条记录的数量、默认取消、关联录制选项正确。 |
| I18N03 对战与复盘 | 先拆出动作、状态、事件和筛选标识，再翻译地图、资源、编组、生产、技能、协议、播报、指令详情和日志。实时与复盘共用术语和事件格式化。 | 切换后已有播报能重新显示，事件数量、编组成员和指令参数不变。两种语言都能区分断连、未入局、等待快照和快照过期。 |
| I18N04 战局参谋 | 接入下面的请求语言规则，覆盖设置、摘要、提醒、快捷问题、手动及自动分析、问答和错误。 | 同一局先中文提问，再切英文提问。第一条回答与引用保持原文，第二条使用英文，切换本身不产生模型调用。 |
| I18N05 桌面与分发回归 | 执行下方自动检查和隔离演示，检查实际窗口、旧录制及 Windows 解压包。同步桌面使用说明和新增语言步骤。 | 两种语言都能从准备对战走到回放。英文界面没有漏译的应用文案，用户看不到翻译键，长文本不遮挡操作。 |
| I18N06 实机与真实模型 | 分别随 UI02 和 LLM04、LLM07 验证。 | Windows 一体化窗口切换后可继续操作同一局，录制连续。真实模型按指定语言回答，历史回答与依据保持原文。 |

### 哪些文字能随语言改变

- **游戏术语。** 复用[地图双语表](../../apps/desktop/src/renderer/lib/map-label.ts)和 [SDK 单位资料](../../framework/sdk/src/catalog.ts)中的 `unitProfile(typeId)?.english`。保留中英文和地图编号搜索，避免英文名称重复显示。在[游戏数据词表](../../game-data/localization/)按模板、词条键和协议 ID 维护中英文名。技能要结合对象模板与技能 ID，同为 `deploy` 的基地车和采矿车展开目标不同。
- **程序判断。** [编组指令](../../apps/desktop/src/renderer/lib/field-order.ts)、瞄准模式、聊天角色、[日志筛选](../../apps/desktop/src/renderer/components/runtime-log.tsx)和对应 CSS 使用稳定标识。中英文明确指令映射到同一动作，仍需玩家确认和状态复核。普通问题、歧义输入和模型输出不得触发发令。单位呼号和分组身份保持稳定。
- **动态内容。** [战报](../../apps/desktop/src/renderer/lib/battle-report.ts)与[回放时间线](../../apps/desktop/src/renderer/lib/replay-timeline.ts)保存事件类型和参数，到展示时才生成语句。对 [Runtime 指令说明](../../framework/runtime/src/command-labels.ts)和应用错误保留可供桌面格式化的结构化信息，沿用现有调用方的默认输出。切换语言不会新增日志、改变统计或重算决策。
- **历史和外部内容。** [对战记录](../../apps/desktop/src/match-history.ts)用「手动对局」「对局地图」判断合并，[删除校验](../../apps/desktop/src/main/match-history.ts)比较原始行。将这些旧值隔离在存取适配层，显示时再翻译，删除仍传原始行。内置机器人按稳定 ID 翻译，无法可靠识别的旧名称、玩家输入、第三方项目名、脚本日志、路径和原始报错保留原文。系统自带的文件选择器控件由操作系统决定语言。

### 战局参谋的请求边界

由 [AdvisorHost](../../apps/desktop/src/main/advisor-host.ts) 在启动及切换时把有效语言传给 [Worker](../../apps/desktop/src/main/advisor-worker.ts)。更新现有会话的语言，不调用会清空记录的 `stop()`。[AdvisorSession](../../framework/advisor/src/session.ts) 接受请求时固定语言，同一请求的重试沿用该值。切换前发出的请求允许按原语言完成。

[分析和问答提示词](../../framework/advisor/src/engine.ts)按发起时的语言选择，提示词版本为 `battle-2`。最近一次分析的 `analyzed.language` 保留该次请求语言。[本地事实和提醒](../../framework/advisor/src/facts.ts)的显示文案与证据 ID、时效判断分开。当前摘要随界面更新，既有问答、建议及其引用保留原文和原来的有效期。保持只读边界、脱敏范围、输出校验、频率和预算。未传语言的框架调用沿用中文。

## 验收和后续语言

1. **自动检查。** 按[仓库验证顺序](verification.md#自动化与构建)执行框架测试和桌面构建，再跑 `test:agent`、`test:battle`、`test:workbench`。新测试显式加入 [package.json](../../apps/desktop/package.json) 的执行列表。覆盖系统语言优先级、无效设置、保存冲突、复数、日期、旧记录合并与删除。用模拟模型检查手动、自动、问答及请求中切换，比较调用次数、引用和预算。
2. **隔离演示。** 在 38133 空闲时运行 `node scripts/test-desktop-demo.mjs`，再按 [Windows CI](../../.github/workflows/windows.yml) 验证解压包。脚本用稳定标识定位，独立断言两种语言的关键文案和无障碍名称。覆盖菜单、入局、过期、恢复、退局和下一局，核对切换前后机器人、指挥权和录制连续。用同一段旧录制核对两种语言下的事件、帧和回放位置。
3. **窗口与实机。** 在 1060×760、最小 660×530 和一体化窄栏检查深浅主题、键盘焦点、按钮、长播报和图表。I18N06 单独记录 Windows Steam TUC 1.12 实机和真实模型结果，缺证据时保留待验证状态。演示、编译和模拟模型分别记录。
4. **添加第三种语言。** 在 [languages.ts](../../apps/desktop/src/i18n/languages.ts) 中登记语言代码、自称和匹配规则。下拉框直接读取这份清单。参照 [en-US.ts](../../apps/desktop/src/i18n/en-US.ts) 新建词典，并在 [index.ts](../../apps/desktop/src/i18n/index.ts) 的 `dictionaries` 中静态注册。保持具名参数一致，按 `Intl.PluralRules` 覆盖复数形式。新增页面文案走 `tr` 或 `translatedLabels`，避免在模块初始化时生成固定译文。
5. **扩展动态内容。** 先在[游戏词表](../../game-data/localization/)补齐游戏名称，再在 [game.ts](../../apps/desktop/src/i18n/game.ts) 和 [orders.ts](../../apps/desktop/src/i18n/orders.ts) 增加桌面专用术语和指令格式化，主进程[指令记录](../../apps/desktop/src/main/command-labels.ts)补充相应的显示字段。沿用原对象 ID、命令、回执与存档。需要新的本地指令别名时，为歧义、否定和询问增加反例。同步扩展参谋的 `AdvisorLanguage`、提示词和本地事实文案。按上面的步骤补齐测试。首版不依赖在线翻译服务，不改变游戏本体语言、HTTP 契约、Bot API 或录制格式。
