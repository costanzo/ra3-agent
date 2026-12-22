import type { Terrain } from '../../../sdk/src';

const layouts = ['plain', 'coast', 'ridge'] as const;
const disruptions = ['cash', 'power', 'units', 'refinery', 'gap', 'timeout'] as const;

export type Disruption = (typeof disruptions)[number];
export interface ScenarioConfig {
  name: string;
  objective?: 'infantry_rush';
  map: (typeof layouts)[number];
  spawn: 1 | 2;
  credits: number;
  income: number;
  frames: number;
  events: { at: number; kind: Disruption }[];
}

export interface Suite {
  seed: number;
  repeat: number;
  cases: ScenarioConfig[];
  recordFirst: boolean;
}

function fields(value: unknown, keys: string[], path: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(path + ' 需要对象');
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(path + ' 未知字段 ' + key);
}

function integer(n: unknown, min: number, max: number, key: string) {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(key + ' 需要 ' + min + ' 至 ' + max + ' 的整数');
  }
  return n;
}

function choice<T extends string>(item: unknown, choices: readonly T[], key: string): T {
  const result = choices.find(value => value === item);
  if (!result) throw new Error(key + ' 可选 ' + choices.join(', '));
  return result;
}

export function parseSuite(input: unknown): Suite {
  fields(input, ['seed', 'repeat', 'cases', 'recordFirst'], 'suite');
  const seed = integer(input.seed, 0, 0xffffffff, 'seed');
  const repeat = integer(input.repeat, 1, 1000, 'repeat');
  if (input.recordFirst !== undefined && typeof input.recordFirst !== 'boolean')
    throw new Error('recordFirst 需要布尔值');
  if (!Array.isArray(input.cases) || !input.cases.length || input.cases.length * repeat > 1000) {
    throw new Error('cases 不能为空，单个 Bot 最多 1000 局');
  }
  const names = new Set<string>();
  const cases = input.cases.map((item: unknown, index): ScenarioConfig => {
    const path = 'cases[' + index + ']';
    fields(item, ['name', 'map', 'spawn', 'credits', 'income', 'frames', 'events', 'objective'], path);
    const { name, events = [], income = 125 } = item;
    if (typeof name !== 'string' || !/^[\p{L}\p{N}_-]{1,48}$/u.test(name) || names.has(name)) {
      throw new Error(path + ' 需要唯一名称，支持中英文、数字、下划线和连字符');
    }
    names.add(name);
    const frames = integer(item.frames, 1, 100000, path + '.frames');
    if (!Array.isArray(events) || events.length > 128) throw new Error(path + '.events 最多 128 项');
    let last = 0;
    return {
      ...(item.objective === undefined
        ? {}
        : { objective: choice(item.objective, ['infantry_rush'] as const, path + '.objective') }),
      name,
      frames,
      map: choice(item.map, layouts, path + '.map'),
      spawn: integer(item.spawn, 1, 2, path + '.spawn') as 1 | 2,
      credits: integer(item.credits, 0, 1e8, path + '.credits'),
      income: integer(income, 0, 1e5, path + '.income'),
      events: events.map((event: unknown) => {
        fields(event, ['at', 'kind'], path + '.events');
        const kind = choice(event.kind, disruptions, path + '.kind');
        const at = integer(event.at, Math.max(2, last + 1), frames - (kind === 'gap' ? 3 : 1), path + '.at');
        last = at + (kind === 'gap' ? 2 : 0);
        return { at, kind };
      }),
    };
  });
  if (cases.reduce((sum, item) => sum + item.frames * repeat, 0) > 2_000_000) throw new Error('单个 Bot 最多 200 万帧');
  return { seed, repeat, cases, recordFirst: input.recordFirst ?? false };
}

// Stable across Node versions. No dependence on the order or number of Bot actions.
export function layout(config: ScenarioConfig, seed: number) {
  let state = seed >>> 0;
  function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }
  const starts = [
    { x: 720, y: 1200, slot: 1 },
    { x: 1680, y: 1200, slot: 2 },
  ];
  const origin = { ...starts[config.spawn - 1], z: 210 };
  const oreNodes = starts.flatMap(({ x, y, slot }) =>
    [-1, 1].map(sign => {
      // For ridge keep refinery footprints outside the slope interpolation band.
      // The farthest center is 420 from spawn. 420*cos(1.12) + 85 < 280 clear units.
      const minAngle = config.map === 'ridge' ? 1.12 : 0.92;
      const angle = (slot === 1 ? 0 : Math.PI) + sign * (minAngle + random() * (1.34 - minAngle));
      const distance = 530 + random() * 70;
      return { x: x + Math.cos(angle) * distance, y: y + Math.sin(angle) * distance, angle: angle + Math.PI };
    }),
  );
  const elevations = Array.from({ length: 61 * 61 }, (_, index) => {
    const x = (index % 61) * 40,
      y = Math.floor(index / 61) * 40;
    if (config.map === 'coast' && (x < 480 || x > 1920)) return 185;
    if (config.map === 'ridge' && Math.abs(x - 1200) < 200 && Math.abs(y - 1200) < 220) return 275;
    return 210;
  });
  const terrain: Terrain = {
    name: config.map,
    width: 2400,
    height: 2400,
    columns: 61,
    rows: 61,
    step: 40,
    waterHeight: 200,
    elevations,
    landmarks: { starts, oreNodes },
  };
  return { origin, terrain };
}
