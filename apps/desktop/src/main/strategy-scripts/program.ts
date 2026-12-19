import type { InfantryTotals, ProductionInputV1, ReinforcementGoalV1 } from '../../strategy-script';

export type Scalar = number | boolean | null;
type Value = Scalar | ValueObject;
interface ValueObject {
  readonly [key: string]: Value;
}

export type Operator = '+' | '-' | '*' | '/' | '%' | '<' | '<=' | '>' | '>=' | '===' | '!==' | '&&' | '||';
export type Expression =
  | { kind: 'literal'; value: Scalar }
  | { kind: 'name'; name: string }
  | { kind: 'field'; object: Expression; key: string }
  | { kind: 'unary'; op: '!' | '+' | '-'; value: Expression }
  | { kind: 'binary'; op: Operator; left: Expression; right: Expression }
  | { kind: 'conditional'; test: Expression; yes: Expression; no: Expression }
  | { kind: 'object'; fields: readonly { key: string; value: Expression }[] };

export type Statement =
  | { kind: 'const'; name: string; value: Expression }
  | { kind: 'if'; test: Expression; yes: readonly Statement[]; no: readonly Statement[] }
  | { kind: 'return'; value: Expression };

export interface RuleProgram {
  parameter: string;
  body: readonly Statement[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function whole(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function counts(value: unknown, max: number): InfantryTotals | undefined {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    !whole(value.peacekeeper, max) ||
    !whole(value.javelin, max)
  )
    return;
  return { peacekeeper: value.peacekeeper, javelin: value.javelin };
}

export function readInput(value: unknown): ProductionInputV1 | undefined {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !(value.credits === null || whole(value.credits, Number.MAX_SAFE_INTEGER)) ||
    !whole(value.remainingQueueCost, Number.MAX_SAFE_INTEGER)
  )
    return;
  const owned = counts(value.owned, Number.MAX_SAFE_INTEGER);
  const queued = counts(value.queued, Number.MAX_SAFE_INTEGER);
  if (owned && queued)
    return {
      credits: value.credits,
      complete: value.complete,
      owned,
      queued,
      remainingQueueCost: value.remainingQueueCost,
    };
}

export function readGoal(value: unknown): ReinforcementGoalV1 | null {
  if (value === null) return null;
  if (!isRecord(value) || Object.keys(value).length !== 2) throw new Error('返回值须为补员目标或 null');
  const targets = counts(value.targets, 1000);
  if (!targets) throw new Error('targets 须包含两种步兵且数量为 0 至 1000 的整数');
  if (!whole(value.reserveCredits, Number.MAX_SAFE_INTEGER)) throw new Error('reserveCredits 须为非负整数');
  return { targets, reserveCredits: value.reserveCredits };
}

function numeric(value: Value): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('运算需要有限数值');
  return value;
}

function binary(operator: Exclude<Operator, '&&' | '||'>, left: Value, right: Value): Scalar {
  switch (operator) {
    case '===':
      return left === right;
    case '!==':
      return left !== right;
    case '+':
      return numeric(left) + numeric(right);
    case '-':
      return numeric(left) - numeric(right);
    case '*':
      return numeric(left) * numeric(right);
    case '/':
      return numeric(left) / numeric(right);
    case '%':
      return numeric(left) % numeric(right);
    case '<':
      return numeric(left) < numeric(right);
    case '<=':
      return numeric(left) <= numeric(right);
    case '>':
      return numeric(left) > numeric(right);
    case '>=':
      return numeric(left) >= numeric(right);
  }
}

export function evaluate(program: RuleProgram, input: ProductionInputV1): ReinforcementGoalV1 | null {
  type Scope = Map<string, Value>;
  let budget = 1500;

  function step(): void {
    if (--budget < 0) throw new Error('脚本超过执行步数上限');
  }

  function expression(node: Expression, scope: Scope): Value {
    step();
    switch (node.kind) {
      case 'literal':
        return node.value;
      case 'name': {
        const value = scope.get(node.name);
        if (value === undefined) throw new Error(`变量 ${node.name} 不在当前作用域`);
        return value;
      }
      case 'field': {
        const value = expression(node.object, scope);
        if (value === null || typeof value !== 'object' || !Object.hasOwn(value, node.key)) {
          throw new Error(`无法读取字段 ${node.key}`);
        }
        return value[node.key];
      }
      case 'unary': {
        const value = expression(node.value, scope);
        if (node.op === '!') return !value;
        return node.op === '-' ? -numeric(value) : numeric(value);
      }
      case 'binary': {
        const left = expression(node.left, scope);
        if (node.op === '&&') return left && expression(node.right, scope);
        if (node.op === '||') return left || expression(node.right, scope);
        return binary(node.op, left, expression(node.right, scope));
      }
      case 'conditional':
        return expression(expression(node.test, scope) ? node.yes : node.no, scope);
      case 'object':
        return Object.fromEntries(node.fields.map(field => [field.key, expression(field.value, scope)]));
    }
  }

  function block(statements: readonly Statement[], scope: Scope): Value | undefined {
    for (const statement of statements) {
      step();
      if (statement.kind === 'return') return expression(statement.value, scope);
      if (statement.kind === 'const') {
        scope.set(statement.name, expression(statement.value, scope));
      } else {
        const branch = expression(statement.test, scope) ? statement.yes : statement.no;
        const returned = block(branch, new Map(scope));
        if (returned !== undefined) return returned;
      }
    }
  }

  const scope = new Map<string, Value>([
    [program.parameter, { ...input, owned: { ...input.owned }, queued: { ...input.queued } }],
  ]);
  return readGoal(block(program.body, scope));
}
