# 游戏数据

[manifest.json](manifest.json) 列出游戏构建、EA XML 提交号、默认语言和各资源路径。Launcher、SDK、桌面和官网通过模板名、对象 ID 和词条键关联数据。HTTP 和 Bot 元数据契约见 [contracts](../contracts/)。

## 修改哪份文件

| 需求 | 手工维护的文件 | 关联方式 |
| --- | --- | --- |
| 增加可识别对象 | [单位](catalog/units.json)、[建筑](catalog/buildings.json) | `template` 唯一，`id` 为游戏对象 ID。建筑的 `variants` 指向同一主模板。单位变体用 `nameKey` 引用所属家族。 |
| 调整价格、生产或前置 | [生产关系](catalog/production.json)、[科技](catalog/technologies.json) | 按模板查找。产品和前置建筑引用主对象 ID，科技等级通过 `upgrade` 引用同文件的 `upgrades`。 |
| 修改技能、模式、协议或下令距离 | [技能与模式](catalog/abilities.json)、[协议](catalog/protocols.json)、[下令限制](catalog/attack-limits.json) | 技能和模式按单位模板定义，协议用协议 ID。下令距离和 XML 武器实际射程有各自的含义。 |
| 修改译名 | [中文](localization/zh-CN.json)、[英文](localization/en-US.json) | `objects` 使用家族或建筑模板，`protocols` 使用协议 ID，`terms` 使用技能、模式和科技词条键。同一 `deploy` 可根据展开目标引用不同词条。 |
| 修改图鉴 | [家族列表](catalog/roster.json)、[介绍](localization/unit-notes.zh-CN.json)、[武器标签](localization/weapon-labels.zh-CN.json) | 家族列表确定顺序、分类和页面路径。介绍按家族模板索引，武器标签按武器 ID 索引。只改文案无需重新导入 XML。 |
| 调整原生派发 | [Steam TUC 1.12 参数](profiles/steam_tuc_112/dispatch.json) | 技能按能力 ID 引用 `hash` 和 `type`，模式按模板引用 `hash`。`unload` 走专用路径。变更需对应游戏构建的验证证据。 |

例如调整守护者坦克的二级许可时，在科技表查找 `AlliedAntiVehicleVehicleTech1`。修改该单位的 `upgrade` 只影响它，修改 `upgrades.heightened_clearance` 会影响使用这组许可的全部单位。仅改提示文字时，在两种语言的 `terms.heightened_clearance` 中维护。

## XML 快照

按[官网图鉴说明](../apps/site/README.md#图鉴数据)取得清单指定版本的 XML。两个导入器均支持 `--check` 只读比对。普通构建只需要已提交的快照。

- [单位导入器](../apps/site/scripts/import-units.py)读取家族列表，生成[形态和属性](catalog/unit-profiles.json)与[护甲模板](catalog/armors.json)。形态按生效条件绑定护甲 ID。图鉴通过武器 ID 读取射程和伤害。
- [武器导入器](../scripts/import-weapons.py)生成[武器与弹头](catalog/weapons.json)、[挂载与分类](catalog/loadouts.json)和[属性修正](catalog/modifiers.json)。星级和缩小光线的倍率直接来自属性修正表。

## 版本与验证

`manifest.schemaVersion` 描述源文件布局，SDK 回放包有自己的版本和内容摘要。当前源格式只接受 `steam_tuc_112`，默认中文。调整资源路径或新增版本时，同步更新 [Schema](schemas/)、[目录校验](../framework/scripts/game-data.mjs)、[Launcher 内嵌资源](../apps/launcher/game/src/catalogs/resources.rs)和相关静态导入。Launcher 保持单文件发布，修改内嵌数据后需重新构建。

在仓库根目录按以下顺序验证。首条命令可单独检查源格式、引用、翻译覆盖和派发参数。完整构建还会运行 SDK 的目录校验。官网需要 Node.js 22.23.4 或更高版本。

```sh
node --test framework/scripts/game-data.test.mjs
python -m unittest discover -s scripts -p "test_ra3*.py"
cargo test --locked --manifest-path apps/launcher/Cargo.toml --workspace
npm --prefix framework test
npm --prefix apps/desktop run build
npm --prefix apps/site run build
```

## 回放归档

公开数据包只包含 SDK 所需数据，原生派发参数与图鉴文案均留在各自的资源中。各进程在初始化时建立只读索引，可用指令仍取决于当帧快照。见[游戏目录和脚本边界](../ARCHITECTURE.md#游戏目录和脚本边界)。

框架构建将公开数据包写入 `generated/<contentHash>.catalog.json`。该目录由 Git 忽略。需要长期复算时，将对应版本的数据包、Bot 和录制一起另存。也可以通过 SDK 命令 `ra3-bot --export-catalog` 导出当前数据包。用法见[回放指南](../framework/sdk/README.md#catalog-replay)。
