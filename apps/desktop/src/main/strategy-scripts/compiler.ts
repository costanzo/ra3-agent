import ts from 'typescript';
import {
  scriptLimits,
  type ProductionInputV1,
  type ReinforcementGoalV1,
  type ScriptDiagnostic,
  type ScriptDraft,
  type ScriptTest,
  type ScriptTestResult,
  type ScriptValidation,
} from '../../strategy-script';
import {
  evaluate,
  isRecord,
  readGoal,
  readInput,
  type Expression,
  type Operator,
  type RuleProgram,
  type Statement,
} from './program';

const declarations = `
interface InfantryTotals {
  readonly peacekeeper: number;
  readonly javelin: number;
}
interface ProductionInputV1 {
  readonly credits: number | null;
  readonly complete: boolean;
  readonly owned: InfantryTotals;
  readonly queued: InfantryTotals;
  readonly remainingQueueCost: number;
}
interface ReinforcementGoalV1 {
  readonly targets: InfantryTotals;
  readonly reserveCredits: number;
}
`;

const operators = new Set<string>(['+', '-', '*', '/', '%', '<', '<=', '>', '>=', '===', '!==', '&&', '||']);
const unsafeNames = new Set(['constructor', 'prototype', '__proto__']);

class RuleSyntaxError extends Error {
  constructor(readonly diagnostic: ScriptDiagnostic) {
    super(diagnostic.message);
  }
}

function at(file: ts.SourceFile, position: number, message: string): ScriptDiagnostic {
  const { line, character } = file.getLineAndCharacterOfPosition(position);
  return { line: line + 1, column: character + 1, message };
}

function lower(file: ts.SourceFile): RuleProgram {
  let remaining = 450;

  function reject(node: ts.Node, message: string): never {
    throw new RuleSyntaxError(at(file, node.getStart(file), message));
  }

  function step(node: ts.Node): void {
    if (--remaining < 0) reject(node, '脚本超过语法复杂度上限');
  }

  function name(node: ts.Identifier): string {
    if (unsafeNames.has(node.text)) reject(node, '该字段名不可用');
    return node.text;
  }

  function expression(node: ts.Expression): Expression {
    step(node);
    if (ts.isParenthesizedExpression(node)) return expression(node.expression);
    if (ts.isIdentifier(node)) return { kind: 'name', name: name(node) };
    if (ts.isNumericLiteral(node) && Number.isFinite(Number(node.text)))
      return { kind: 'literal', value: Number(node.text) };
    if (node.kind === ts.SyntaxKind.NullKeyword) return { kind: 'literal', value: null };
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      return { kind: 'literal', value: node.kind === ts.SyntaxKind.TrueKeyword };
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isIdentifier(node.name)) {
      return { kind: 'field', object: expression(node.expression), key: name(node.name) };
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const op = ts.tokenToString(node.operator);
      if (op === '+' || op === '-' || op === '!') return { kind: 'unary', op, value: expression(node.operand) };
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.getText(file);
      if (operators.has(op))
        return { kind: 'binary', op: op as Operator, left: expression(node.left), right: expression(node.right) };
    }
    if (ts.isConditionalExpression(node)) {
      return {
        kind: 'conditional',
        test: expression(node.condition),
        yes: expression(node.whenTrue),
        no: expression(node.whenFalse),
      };
    }
    if (ts.isObjectLiteralExpression(node)) {
      const fields = node.properties.map(property => {
        if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) {
          return reject(property, '对象字段须使用固定名称，并显式指定值');
        }
        return { key: name(property.name), value: expression(property.initializer) };
      });
      return { kind: 'object', fields };
    }
    return reject(node, '表达式不受支持。请使用数值、字段、条件或对象');
  }

  function statements(nodes: readonly ts.Statement[]): Statement[] {
    return nodes.flatMap((node): Statement[] => {
      step(node);
      if (ts.isReturnStatement(node) && node.expression)
        return [{ kind: 'return', value: expression(node.expression) }];
      if (ts.isVariableStatement(node) && !node.modifiers && node.declarationList.flags & ts.NodeFlags.Const) {
        return node.declarationList.declarations.map(decl => {
          if (!ts.isIdentifier(decl.name) || !decl.initializer || decl.type) {
            return reject(decl, '请使用带初始值的 const 变量，由编译器推断类型');
          }
          return { kind: 'const', name: name(decl.name), value: expression(decl.initializer) };
        });
      }
      if (ts.isIfStatement(node)) {
        const branch = (statement: ts.Statement | undefined): Statement[] =>
          !statement ? [] : statements(ts.isBlock(statement) ? statement.statements : [statement]);
        return [
          {
            kind: 'if',
            test: expression(node.expression),
            yes: branch(node.thenStatement),
            no: branch(node.elseStatement),
          },
        ];
      }
      return reject(node, '语句不受支持。请使用 const、if 或 return');
    });
  }

  const [entry] = file.statements;
  if (
    file.statements.length !== 1 ||
    !ts.isFunctionDeclaration(entry) ||
    entry.name?.text !== 'reinforcement' ||
    entry.modifiers?.length !== 1 ||
    entry.modifiers[0].kind !== ts.SyntaxKind.ExportKeyword ||
    !entry.body ||
    entry.asteriskToken ||
    entry.typeParameters ||
    entry.parameters.length !== 1
  ) {
    return reject(entry ?? file, '脚本必须只导出一个 reinforcement 函数');
  }
  const [input] = entry.parameters;
  if (
    !ts.isIdentifier(input.name) ||
    input.type?.getText(file) !== 'ProductionInputV1' ||
    input.initializer ||
    input.questionToken ||
    input.dotDotDotToken ||
    input.modifiers
  ) {
    return reject(input, '参数类型须为 ProductionInputV1');
  }
  const output = entry.type?.getText(file).replace(/\s/g, '');
  if (
    output !== 'ReinforcementGoalV1|null' &&
    output !== 'null|ReinforcementGoalV1' &&
    output !== 'ReinforcementGoalV1'
  ) {
    return reject(entry, '返回类型须为 ReinforcementGoalV1 或 ReinforcementGoalV1 | null');
  }
  return { parameter: name(input.name), body: statements(entry.body.statements) };
}

function compile(source: string): { program?: RuleProgram; diagnostics: ScriptDiagnostic[] } {
  const file = ts.createSourceFile('script.ts', source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  const scanner = ts.createScanner(ts.ScriptTarget.ESNext, false, ts.LanguageVariant.Standard, source);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (
      (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) &&
      /@ts-(?:ignore|expect-error|nocheck)\b/.test(scanner.getTokenText())
    ) {
      return { diagnostics: [at(file, scanner.getTokenStart(), '补员脚本无法关闭类型检查')] };
    }
  }
  const api = ts.createSourceFile('strategy.d.ts', declarations, ts.ScriptTarget.ESNext, true);
  const files = new Map([
    [file.fileName, file],
    [api.fileName, api],
  ]);
  const host: ts.CompilerHost = {
    getSourceFile: name => files.get(name),
    getDefaultLibFileName: () => '',
    writeFile: () => {},
    getCurrentDirectory: () => '',
    getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: name => files.has(name),
    readFile: name => files.get(name)?.text,
  };
  const check = ts.createProgram({
    rootNames: [...files.keys()],
    host,
    options: { noResolve: true, noLib: true, noEmit: true, strict: true, target: ts.ScriptTarget.ESNext },
  });
  const format = (issues: readonly ts.Diagnostic[]): ScriptDiagnostic[] =>
    issues.slice(0, 20).map(issue => {
      const message = ts.flattenDiagnosticMessageText(issue.messageText, '\n');
      return issue.start === undefined ? { message } : at(file, issue.start, message);
    });
  const syntax = format(check.getSyntacticDiagnostics(file));
  if (syntax.length) return { diagnostics: syntax };
  let program: RuleProgram;
  try {
    program = lower(file);
  } catch (error) {
    if (error instanceof RuleSyntaxError) return { diagnostics: [error.diagnostic] };
    throw error;
  }
  const semantic = format(check.getSemanticDiagnostics(file));
  return semantic.length ? { diagnostics: semantic } : { program, diagnostics: [] };
}

const testInput: ProductionInputV1 = {
  credits: 1600,
  complete: true,
  owned: { peacekeeper: 3, javelin: 2 },
  queued: { peacekeeper: 0, javelin: 0 },
  remainingQueueCost: 0,
};
const builtInTests = [
  { name: '资金缺失', input: { ...testInput, credits: null } },
  { name: '资金有限', input: { ...testInput, credits: 300 } },
  { name: '训练中', input: { ...testInput, queued: { peacekeeper: 0, javelin: 2 }, remainingQueueCost: 450 } },
  { name: '兵力已达标', input: { ...testInput, owned: { peacekeeper: 5, javelin: 5 } } },
  { name: '观测不完整', input: { ...testInput, complete: false } },
];

function parseTests(text: string): ScriptTest[] {
  if (!text.trim()) return [];
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error('测试用例需要有效的 JSON');
  }
  if (!Array.isArray(input) || input.length > 24) throw new Error('测试用例须为数组，最多 24 项');
  return input.map((item: unknown, index) => {
    if (!isRecord(item) || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 64) {
      throw new Error(`测试 ${index + 1} 需要 1 至 64 字的名称`);
    }
    const input = readInput(item.input);
    if (!input) throw new Error(`测试「${item.name}」的输入不符合 ProductionInputV1`);
    try {
      return { name: item.name.trim(), input, expected: readGoal(item.expected) };
    } catch (error) {
      throw new Error(`测试「${item.name}」的预期值无效`, { cause: error });
    }
  });
}

function runTest(
  program: RuleProgram,
  test: { name: string; input: ProductionInputV1; expected?: ReinforcementGoalV1 | null },
): ScriptTestResult {
  try {
    const actual = evaluate(program, test.input);
    return {
      name: test.name,
      passed: test.expected === undefined || JSON.stringify(actual) === JSON.stringify(test.expected),
      expected: test.expected,
      actual,
    };
  } catch (error) {
    return {
      name: test.name,
      passed: false,
      expected: test.expected,
      error: error instanceof Error ? error.message : '测试运行失败',
    };
  }
}

export interface CompiledDraft {
  validation: ScriptValidation;
  program?: RuleProgram;
}

export function validateDraft(draft: ScriptDraft): CompiledDraft {
  const invalid = (message: string): CompiledDraft => ({
    validation: { ok: false, diagnostics: [{ message }], tests: [] },
  });
  if (!draft.name.trim() || draft.name.length > scriptLimits.name) return invalid('请填写 1 至 48 字的脚本名称');
  if (!draft.source.trim() || draft.source.length > scriptLimits.source) return invalid('脚本需要 1 至 12000 个字符');
  if (draft.tests.length > scriptLimits.tests) return invalid('测试内容最多 16000 个字符');
  const { program, diagnostics } = compile(draft.source);
  if (!program) return { validation: { ok: false, diagnostics, tests: [] } };
  let custom: ScriptTest[];
  try {
    custom = parseTests(draft.tests);
  } catch (error) {
    return invalid(error instanceof Error ? error.message : '测试读取失败');
  }
  const tests = [...builtInTests, ...custom].map(test => runTest(program, test));
  const ok = tests.every(test => test.passed);
  return { validation: { ok, diagnostics, tests }, program: ok ? program : undefined };
}
