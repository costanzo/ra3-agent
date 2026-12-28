import { botBanner, recorded } from './fixtures';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createWorld, eventSupport, WorldDiffer, type Snapshot } from '../../sdk/src';
import { ManagerPipeline } from '../../sdk/src/manager-pipeline';
import { BotProcess } from '../../runtime/src/bot/process';

const position = { x: 100, y: 200, z: 0 };
const enemy = {
  id: 'a',
  typeId: 'Peacekeeper',
  playerId: 2,
  ownership: 'enemy',
  position,
  contained: false,
  health: { current: 10, max: 10 },
} as const;
const own = { ...enemy, ownership: 'local', playerId: 1 } as const;
const roster = { self: { id: 1, unitsComplete: true }, allies: [], enemies: [{ id: 2 }] };
const economy = {
  credits: 400,
  complete: true,
  remainingQueueCost: 0,
};

function snapshot(sequence: number, fields: Partial<Snapshot> = {}): Snapshot {
  return {
    matchId: 'match',
    mode: 'observe',
    sequence,
    capturedAt: sequence * 100,
    roster,
    capabilities: { canControl: true, canBuild: false, canTrain: true },
    source: 'demo',
    units: [],
    observedUnits: [],
    buildings: [],
    enemies: [],
    structures: [],
    producers: [],
    yards: [],
    economy,
    ...fields,
  };
}

function series() {
  const differ = new WorldDiffer();
  return (n: number, fields: Partial<Snapshot> = {}) =>
    differ.update(createWorld(snapshot(n, fields))).events.map(event => event.type);
}

test('first observation, duplicate, out-of-order, gaps and reset never replay stale events', () => {
  const differ = new WorldDiffer();
  const frame = (n: number, fields: Partial<Snapshot> = {}) => differ.update(createWorld(snapshot(n, fields)));
  assert.deepEqual(frame(5, { observedUnits: [enemy] }), { state: 'baseline', events: [] });
  assert.equal(frame(5).state, 'ignored');
  assert.equal(frame(4).state, 'ignored');
  assert.equal(frame(6).events[0].type, 'enemy_lost');
  assert.equal(frame(8, { observedUnits: [enemy] }).state, 'coalesced');
  assert.equal(frame(9, { capturedAt: 4000 }).state, 'baseline');
  assert.equal(frame(10).state, 'baseline');
  assert.equal(frame(1, { matchId: 'next', observedUnits: [own] }).state, 'baseline');
  differ.reset();
  assert.equal(frame(2, { matchId: 'next' }).state, 'baseline');
});

test('loss, reappearance, transfer, containment and ID reuse do not prove death or production', () => {
  const step = series();
  step(1);
  assert.deepEqual(step(2, { observedUnits: [enemy] }), ['enemy_spotted']);
  assert.deepEqual(step(3), ['enemy_lost']);
  assert.deepEqual(step(4, { observedUnits: [enemy] }), ['enemy_spotted']);
  assert.deepEqual(step(5, { observedUnits: [own] }), ['unit_owner_changed']);
  assert.deepEqual(step(6, { observedUnits: [{ ...own, contained: true }] }), ['unit_containment_changed']);
  assert.deepEqual(step(7, { observedUnits: [{ ...own, typeId: 'AttackDog' }] }), [
    'unit_appeared',
    'unit_disappeared',
  ]);
  assert.deepEqual(step(8, { roster: { ...roster, self: { id: 1, unitsComplete: false } } }), []);
  assert.deepEqual(step(9, { observedUnits: [own] }), []);
  assert.deepEqual(step(10), ['unit_disappeared']);
  assert.deepEqual(step(11, { observedUnits: [{ ...enemy, id: undefined }] }), []);
  assert.deepEqual(step(12, { roster: { ...roster, enemies: null } }), []);
  assert.deepEqual(step(13, { observedUnits: [enemy] }), []);
});

test('only a demo health transition confirms destruction, simultaneous player IDs are not merged', () => {
  for (const source of ['native', 'demo'] as const) {
    const step = series();
    step(1, { source, observedUnits: [enemy, own] });
    const dead = { ...enemy, health: { current: 0, max: 10 } };
    const fields = { source, observedUnits: [dead, own] };
    assert.deepEqual(step(2, fields), source === 'demo' ? ['unit_destroyed'] : []);
    assert.deepEqual(step(3, fields), []);
    assert.deepEqual(step(4, { source, observedUnits: [own] }), ['enemy_lost']);
    assert.equal(eventSupport(createWorld(snapshot(4, fields))).productionCompleted, source === 'demo');
  }
});

test('power reports edges only, unknown readings break the comparison', () => {
  const step = series();
  const power = (generated: number) => ({ economy: { ...economy, power: { generated, consumed: 100 } } });
  step(1, power(100));
  assert.deepEqual(step(2, power(80)), ['power_shortage']);
  assert.deepEqual(step(3, power(60)), []);
  assert.deepEqual(step(4, power(100)), ['power_restored']);
  assert.deepEqual(step(5), []);
  assert.deepEqual(step(6, power(80)), []);
  assert.deepEqual(step(8, power(110)), ['power_restored']);
  assert.deepEqual(step(10, power(90)), ['power_shortage']);
  assert.deepEqual(step(35, power(110)), []);
});

test('construction needs a newly placed structure and a ready queue, cancellation never completes work', () => {
  const step = series();
  const building = { kind: 'barracks', position } as const;
  const yard = (ready?: boolean) => ({
    constructionComplete: true,
    yards: [
      { id: 'yard', costs: {}, available: true, queue: ready === undefined ? [] : [{ kind: building.kind, ready }] },
    ],
  });
  step(1, yard());
  assert.deepEqual(step(2, yard(false)), ['building_started']);
  assert.deepEqual(step(3, yard(true)), []);
  assert.deepEqual(step(4, yard()), []);
  step(5, yard(true));
  assert.deepEqual(step(6, { ...yard(), structures: [building] }), ['building_completed']);
  step(7, { ...yard(true), structures: [building] });
  assert.deepEqual(step(8, { ...yard(), structures: [building] }), []);
  step(9, { producers: [{ id: 'p', costs: {}, available: true, queue: ['peacekeeper'] }] });
  assert.deepEqual(step(10), []);
});

test('invalid manager graphs are rejected before any manager is started', async () => {
  const context = { log() {}, matchId: 'match' };
  const graph = new ManagerPipeline();
  assert.throws(() => graph.register({ id: 'unit' }), /重复/);
  graph.register({ id: 'a', requires: ['b'] });
  graph.register({ id: 'b', requires: ['a'] });
  await assert.rejects(graph.start(context), /循环依赖/);
  const missing = new ManagerPipeline();
  missing.register({ id: 'c', requires: ['missing'] });
  await assert.rejects(missing.start(context), /missing/);
});

test('manager failures are isolated to dependents, cleanups run once in reverse order', async () => {
  const graph = new ManagerPipeline();
  const calls: string[] = [],
    logs: string[] = [];
  graph.register({
    id: 'child',
    requires: ['bad'],
    onStart() {
      calls.push('child');
    },
    onFrame() {
      calls.push('stale');
    },
    onEnd() {
      calls.push('end child');
      throw Error('cleanup');
    },
  });
  graph.register({
    id: 'bad',
    async onStart() {
      calls.push('bad');
    },
    async onFrame() {
      calls.push('failed');
      throw Error('broken');
    },
    onEnd() {
      calls.push('end bad');
    },
  });
  graph.register({
    id: 'healthy',
    onFrame() {
      calls.push('healthy');
    },
  });
  await graph.start({ matchId: 'match', log: line => logs.push(line) });
  assert.throws(() => graph.register({ id: 'late' }), /configureManagers/);
  const differ = new WorldDiffer();
  for (const i of [1, 2]) {
    const world = createWorld(snapshot(i));
    await graph.update(world, differ.update(world));
  }
  assert.throws(() => graph.get('child'), /不可用/);
  assert.equal(graph.get('economy').economy.credits, 400);
  assert.equal(graph.get('building').mainBase, undefined);
  assert.equal(graph.get('production').idleProducers.length, 0);
  assert.equal(graph.get('path').nextStep(position, position).state, 'arrived');
  await graph.end();
  await graph.end();
  assert.deepEqual(calls, ['bad', 'child', 'failed', 'healthy', 'healthy', 'end child', 'end bad']);
  assert.equal(logs.length, 3);
});

test('worker awaits feedback, events, updates and strategy, separates match end from stop', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-hooks-'));
  try {
    const entry = resolve(dir, 'bot.cjs'),
      file = resolve(dir, 'steps.jsonl'),
      trail = resolve(dir, 'order.txt');
    writeFileSync(
      entry,
      botBanner +
        `
      const mark = line => require('fs').appendFileSync(${JSON.stringify(trail)}, line + '\\n')
      module.exports = class {
        static apiVersion = 2
        configureManagers(r) {
          r.register({id:'test', onStart(){mark('managerStart')},
            async onFrame(w,c){await Promise.resolve(); mark(c.state)}, onEnd(){mark('managerEnd')}})
        }
        onStart() {mark('start')}
        async onCommandResult(r) {await Promise.resolve(); mark(r.status)}
        async onEvent(e) {await Promise.resolve(); mark(e.type)}
        onStep() {mark('step')}
        onGameEnd(e) {mark(e.result); mark(e.reason)}
        onEnd() {mark('end')}
      }`,
    );
    const receipt = {
      id: 'a',
      action: { type: 'set_stance', stance: 'hold_ground', unitId: 'x' },
      status: 'confirmed',
    } as const;
    for (const boundary of ['match_end', 'match_interrupted', 'eof']) {
      writeFileSync(trail, '');
      const lines: unknown[] = [
        ...recorded({ snapshot: snapshot(1), results: [] }),
        ...recorded({ snapshot: snapshot(2, { observedUnits: [enemy] }), results: [receipt] }),
        ...recorded({ snapshot: snapshot(3), results: [], resetEvents: true }),
      ];
      if (boundary !== 'eof')
        lines.push({
          type: boundary,
          matchId: 'match',
          reason: boundary === 'match_end' ? 'left_match' : 'waiting_for_game',
          results: [receipt],
        });
      writeFileSync(file, lines.map(row => JSON.stringify(row)).join('\n'));
      execFileSync(process.execPath, [resolve('runner/dist/cli.cjs'), entry, '--replay', file]);
      assert.deepEqual(readFileSync(trail, 'utf8').trim().split('\n'), [
        'managerStart',
        'start',
        'baseline',
        'step',
        'confirmed',
        'enemy_spotted',
        'continuous',
        'step',
        'baseline',
        'step',
        ...(boundary !== 'eof' ? ['confirmed'] : []),
        ...(boundary === 'match_end' ? ['unknown', 'left_match'] : []),
        'end',
        'managerEnd',
      ]);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('a throwing or stalled event hook cannot reach the next strategy call', async () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'ra3-events-'));
  try {
    for (const [i, code] of ['throw Error("event failure")', 'return new Promise(()=>{})'].entries()) {
      const entry = resolve(dir, 'hook' + i + '.cjs');
      writeFileSync(entry, 'module.exports=class {static apiVersion=2;onEvent(){' + code + '}onStep(){}}');
      const worker = new BotProcess(entry, 150);
      try {
        await worker.step({ snapshot: snapshot(1), results: [] });
        await assert.rejects(
          worker.step({ snapshot: snapshot(2, { observedUnits: [enemy] }), results: [] }),
          i ? /超时/ : /event failure/,
        );
      } finally {
        worker.end();
      }
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
