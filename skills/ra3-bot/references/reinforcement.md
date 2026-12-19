# 桌面补员脚本

用户要在「小队指挥 → 策略脚本」里调整维和步兵和标枪导弹兵时，交付一个名称、函数源码和自定义测试 JSON。这个入口在未加载 Bot 时显示。涉及建造、移动、侦察或其他兵种时，改用完整 SDK Bot。

## 编写目标

只导出下面这一个函数，保留签名。编辑器提供类型。可使用带初值、自动推断类型的 `const`、`if/else`、`return`、点号取值、算术、严格比较、逻辑和三元表达式。对象写全字段名和值。禁止导入、调用函数、循环、解构、可选链和对象属性简写。

示例「有余款再扩充标枪兵」在扣除队列余款后，资金达到 1500 就把标枪兵目标从 2 调到 5。

```ts
export function reinforcement(input: ProductionInputV1): ReinforcementGoalV1 | null {
  if (!input.complete || input.credits === null) return null;
  const balance = input.credits - input.remainingQueueCost;
  return {
    targets: { peacekeeper: 3, javelin: balance >= 1500 ? 5 : 2 },
    reserveCredits: 500,
  };
}
```

- `null` 表示本轮等待。两种 `targets` 都要填，各为 0–1000 的整数，表示希望维持的总数。宿主按 `owned + queued` 计算缺口，优先尝试维和步兵。调低目标不会撤销在排订单。
- `reserveCredits` 是额外保留的非负安全整数。宿主会扣除 `remainingQueueCost` 和预留资金，再按训练营队列和实际价格决定能否下单。示例中的 `balance` 只用来选目标。

## 验证

在「新草稿」填入名称和源码，把数组粘贴到「自定义测试」并点「验证」。内置 5 项检查脚本能否正常求值，用自定义 `expected` 核对策略。下面三项覆盖阈值两侧和未知资金。

```json
[
  {
    "name": "扣除队列余款后恰好达标",
    "input": {
      "credits": 1800, "complete": true, "remainingQueueCost": 300,
      "owned": { "peacekeeper": 3, "javelin": 2 },
      "queued": { "peacekeeper": 0, "javelin": 1 }
    },
    "expected": { "targets": { "peacekeeper": 3, "javelin": 5 }, "reserveCredits": 500 }
  },
  {
    "name": "扣除队列余款后差一元",
    "input": {
      "credits": 1799, "complete": true, "remainingQueueCost": 300,
      "owned": { "peacekeeper": 3, "javelin": 2 },
      "queued": { "peacekeeper": 0, "javelin": 1 }
    },
    "expected": { "targets": { "peacekeeper": 3, "javelin": 2 }, "reserveCredits": 500 }
  },
  {
    "name": "未知资金时等待",
    "input": {
      "credits": null, "complete": true, "remainingQueueCost": 0,
      "owned": { "peacekeeper": 0, "javelin": 0 },
      "queued": { "peacekeeper": 0, "javelin": 0 }
    },
    "expected": null
  }
]
```

名称 1–48 字符，源码最多 12000 字符，测试最多 16000 字符、24 项，每项名称 1–64 字符。有框架源码时可在桌面测试中调用 `apps/desktop/src/main/strategy-scripts/compiler.ts` 的 `validateDraft({ name, source, tests })`，其中 `tests` 是 JSON 文本。检查 `validation.ok`、`diagnostics` 和每项结果。独立 Bot 的 `tsc` 和 Runner 不执行这个编译器。

已有可观察的对局时可点「用当前对局试跑」，对照当前版本与草稿的目标及下一步。验证和试跑都不会启用草稿。「启用到本局」和「设为默认脚本」分别改变本局和后续对局，按用户要求操作。
