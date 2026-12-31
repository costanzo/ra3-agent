# 游戏数据

`catalog/` 保存 Launcher、SDK 和官网共用的静态数据。HTTP 接口和 Bot 元数据格式见 [contracts](../contracts/)。

| 源文件 | 内容 | 更新方式 |
| --- | --- | --- |
| [game-catalog.json](catalog/game-catalog.json) | 模板 ID、建筑变体、生产关系、科技前置、技能、模式、下令限制和协议 | 在仓库中维护。原生派发参数需要对应游戏版本的验证证据。 |
| [unit-catalog.json](catalog/unit-catalog.json) | 单位家族、形态、属性、护甲、移动与图鉴资料 | 用[单位导入器](../apps/site/scripts/import-units.py)读取 EA XML 和[图鉴文案](../apps/site/src/data/unit-notes.tsv)。 |
| [weapon-catalog.json](catalog/weapon-catalog.json) | 武器挂载、弹头、属性修正和对象分类 | 用[武器导入器](../scripts/import-weapons.py)从同一版 EA XML 生成。 |

## 更新和验证

常规构建直接使用仓库中的快照。重新导入时按[图鉴数据说明](../apps/site/README.md#图鉴数据)取得固定版本的 XML。两条导入命令都支持 `--check`，可以先比较差异。更新后在仓库根目录依次运行以下检查。官网构建需要 Node.js 22.23.4 或更高版本。

```sh
python -m unittest discover -s scripts -p "test_ra3*.py"
cargo test --locked --manifest-path apps/launcher/Cargo.toml --workspace
npm --prefix framework test
npm --prefix apps/desktop run build
npm --prefix apps/site run build
```

Launcher 内嵌游戏和武器目录，更新后需要重新构建。SDK 构建会移除原生派发参数和图鉴文案，生成公开 JSON 和类型。各进程启动时校验数据并建立只读索引，实际可用的指令取决于当帧快照。见[游戏目录和脚本边界](../ARCHITECTURE.md#游戏目录和脚本边界)。

## 回放归档

框架构建将公开数据包写入 `generated/<contentHash>.catalog.json`。该目录由 Git 忽略。需要长期复算时，将对应版本的数据包、Bot 和录制一起另存。也可以通过 SDK 命令 `ra3-bot --export-catalog` 导出当前数据包。用法见[回放指南](../framework/sdk/README.md#catalog-replay)。
