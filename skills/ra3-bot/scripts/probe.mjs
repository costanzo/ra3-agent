import { writeFileSync } from 'node:fs';

// Independent one-frame matches. Replay evaluates candidates without inventing receipts.
function probe(matchId, { threat = false, manual = false, credits = 2000, queue = [] } = {}) {
  const home = { x: 500, y: 500 };
  const position = { x: 650, y: 500 };
  const health = { current: 100, max: 100 };
  const enemy = {
    id: 'contact',
    playerId: 2,
    typeId: 'Peacekeeper',
    targetable: true,
    targetKind: 'infantry',
    position: { x: 750, y: 500 },
    health,
  };
  const snapshot = {
    matchId,
    sequence: 1,
    capturedAt: 1700000000000,
    source: 'demo',
    mode: 'control',
    capabilities: { canControl: true, canTrain: true, canBuild: false, moveTo: true, directAttack: true },
    terrain: {
      name: 'probe', width: 1600, height: 1600, step: 1600, columns: 2, rows: 2,
      waterHeight: 0, elevations: [10, 10, 10, 10],
    },
    roster: {
      self: { id: 1, unitCount: 1, buildingCount: 2, unitsComplete: true, buildingsComplete: true },
      allies: [],
      enemies: [{ id: 2 }],
    },
    units: [{ id: 'actor', kind: 'peacekeeper', available: !manual, position, health, stance: 'guard' }],
    manualUnits: manual ? ['actor'] : [],
    observedUnits: [
      {
        id: 'observed',
        controlId: 'actor',
        playerId: 1,
        typeId: 'Peacekeeper',
        ownership: 'local',
        contained: false,
        position,
        health,
      },
      ...(threat ? [{ ...enemy, ownership: 'enemy', contained: false }] : []),
    ],
    enemies: threat ? [enemy] : [],
    buildings: [
      {
        id: 'base',
        playerId: 1,
        typeId: 'AlliedConstructionYard',
        ownership: 'local',
        constructionYard: true,
        position: home,
      },
      {
        id: 'camp',
        playerId: 1,
        typeId: 'AlliedBarracks',
        ownership: 'local',
        constructionYard: false,
        position: { x: 500, y: 700 },
      },
    ],
    producers: [{ id: 'camp', available: true, costs: { peacekeeper: 200, javelin: 300, attack_dog: 200 }, queue }],
    yards: [],
    structures: [],
    economy: {
      complete: credits !== null && queue !== null,
      credits,
      remainingQueueCost: queue?.length ? 200 : 0,
      power: { generated: 100, consumed: 25 },
    },
  };
  return [
    { snapshot, results: [] },
    { type: 'arbitration', trace: { matchId, sequence: snapshot.sequence, validatedSequence: snapshot.sequence,
      validatedAt: snapshot.capturedAt, mode: snapshot.mode, elapsedMs: 0, candidates: [] } },
    { type: 'match_end', matchId, results: [], reason: 'left_match' },
  ].map(row => JSON.stringify(row)).join('\n');
}

const file = process.argv[2];
if (!file || process.argv.length !== 3) throw new Error('node probe.mjs <新文件.jsonl>');
const cases = [
  probe('quiet'),
  probe('threat', { threat: true }),
  probe('manual', { threat: true, manual: true }),
  probe('low', { credits: 199 }),
  probe('busy', { queue: ['peacekeeper'] }),
  probe('unknown', { credits: null, queue: null }),
];
writeFileSync(file, cases.join('\n') + '\n', { flag: 'wx' });
