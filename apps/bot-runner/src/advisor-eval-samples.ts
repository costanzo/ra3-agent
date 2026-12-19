import { join } from 'node:path';
import { Cadence, TIMEOUT } from '../../../packages/advisor/src/engine';
import { BattleObserver, buildingFor, type BattleFacts } from '../../../packages/advisor/src/facts';
import { readRecording } from '../../../packages/advisor/src/recording';

// The labels are stable and contain neither absolute paths nor match IDs.
const runs = {
  pool: ['01-1v3', '02-2v4', '03-3v1'],
  canals: ['01-1v2', '02-2v1', '03-1v2'],
  infinity: ['01-2v1', '02-1v2', '03-2v1'],
};

export function r05Inputs(root: string, group: string) {
  return Object.entries(runs)
    .flatMap(([map, names]) =>
      names.map((name, i) => ({
        label: map + '-' + (i + 1),
        group: i === 2 ? 'holdout' : 'dev',
        file: join(root, 'r05-b817bbd-' + map, name, 'native.jsonl'),
      })),
    )
    .filter(input => group === 'all' || input.group === group)
    .sort((a, b) => a.group.localeCompare(b.group));
}

export interface Sample {
  id: string;
  group: string;
  atMs: number;
  facts: BattleFacts;
  // These checkpoints are for local scoring only, never passed to analyze().
  following: BattleFacts[];
  endMs: number;
  lossAfterMs?: number;
}

function game(label: string, group: string, start: number) {
  return {
    label,
    group,
    start,
    snapshots: 0,
    discarded: 0,
    elapsedMs: 0,
    pressureEvents: 0,
    requests: 0,
    samples: [] as Sample[],
  };
}

/** Stream a recording. Only retain the scoring horizon after each selected frame. */
export async function collect(inputs: { file: string; label: string; group: string }[], atSeconds?: number) {
  const games: ReturnType<typeof game>[] = [];
  const observer = new BattleObserver();
  const cadence = new Cadence();
  for (const input of inputs) {
    let current: ReturnType<typeof game> | undefined;
    let number = 0,
      next = 0,
      pressed = false,
      previous: readonly string[] = [];
    const cutoffs = atSeconds === undefined ? [90000, 240000] : [atSeconds * 1000];
    for await (const { snapshot, resetEvents, start, discarded } of readRecording(input.file)) {
      if (!current || start) {
        if (games.length >= 32) throw new Error('最多评测 32 局');
        observer.reset();
        cadence.reset();
        next = 0;
        pressed = false;
        previous = [];
        current = game(input.label + (++number === 1 ? '' : '-' + number), input.group, snapshot.capturedAt);
        games.push(current);
      }
      current.snapshots++;
      if (discarded) {
        current.discarded++;
        observer.reset();
        previous = [];
        continue;
      }
      const facts = observer.observe(snapshot, resetEvents);
      if (!facts) continue;
      current.elapsedMs = facts.capturedAt - current.start;
      if (facts.pressure.some(id => !previous.includes(id))) current.pressureEvents++;
      previous = facts.pressure;
      if (cadence.update(facts)) current.requests++;
      for (const sample of current.samples) {
        const delay = facts.capturedAt - sample.facts.capturedAt;
        sample.endMs = delay;
        if (delay >= 0 && delay <= TIMEOUT) sample.following.push(facts);
        if (
          sample.lossAfterMs === undefined &&
          snapshot.roster?.self.buildingsComplete &&
          sample.facts.pressure.some(zone => {
            const id = buildingFor(sample.facts, zone);
            return id && !snapshot.buildings.some(b => b.ownership === 'local' && b.id === id);
          })
        )
          sample.lossAfterMs = delay;
      }
      const timed = next < cutoffs.length && current.elapsedMs >= cutoffs[next];
      const risk = atSeconds === undefined && !pressed && facts.pressure.length > 0;
      if (!timed && !risk) continue;
      while (next < cutoffs.length && current.elapsedMs >= cutoffs[next]) next++;
      if (risk) pressed = true;
      current.samples.push({
        id: current.label + '/' + facts.sequence,
        group: current.group,
        atMs: current.elapsedMs,
        facts,
        following: [],
        endMs: 0,
      });
    }
    if (!current) throw new Error('录制缺少对局');
  }
  const samples = games.flatMap(g => g.samples);
  const rows = games.map(({ start, samples, ...g }) => ({
    ...g,
    sequences: samples.map(s => s.facts.sequence),
    fixed20: Math.floor(g.elapsedMs / 20000),
    fixed30: Math.floor(g.elapsedMs / 30000),
    fixed60: Math.floor(g.elapsedMs / 60000),
  }));
  const sum = (
    key: 'snapshots' | 'discarded' | 'elapsedMs' | 'fixed20' | 'fixed30' | 'fixed60' | 'requests' | 'pressureEvents',
  ) => rows.reduce((n, g) => n + g[key], 0);
  const totals = {
    games: games.length,
    snapshots: sum('snapshots'),
    discarded: sum('discarded'),
    elapsedMs: sum('elapsedMs'),
    fixed20: sum('fixed20'),
    fixed30: sum('fixed30'),
    fixed60: sum('fixed60'),
    pressureEvents: sum('pressureEvents'),
    requests: sum('requests'),
    samples: samples.length,
  };
  return { games: rows, totals, samples };
}
