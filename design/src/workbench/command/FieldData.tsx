import { useState } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { Entity, Field, Squad } from './simulation';

const categories = { unit: '单位', building: '建筑' };
const sides = { friendly: '我方', enemy: '可见敌方' };
const columns = 'grid grid-cols-[minmax(0,1fr)_4rem_4rem] items-center gap-2 px-2 text-right';

function EntityDetails({ entities, squads }: { entities: Entity[]; squads?: Squad[] }) {
  const damaged = entities.filter(entity => entity.health < 100).length;
  const name = entities[0].name;
  return (
    <details className="group">
      <summary className={columns + ' min-h-12 cursor-pointer list-none hover:bg-muted/50 group-open:bg-muted/50'}>
        <span className="flex items-center gap-2 text-left font-medium">
          <ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
          {name}
        </span>
        <span className={damaged ? 'text-warning' : 'text-muted-foreground'}>
          <span className="sr-only">受损</span>
          {damaged}
        </span>
        <span>
          <span className="sr-only">总数</span>
          {entities.length}
        </span>
      </summary>
      <Table aria-label={name + '详情'} className="bg-card text-[13px]">
        <TableHeader>
          <TableRow className="[&>th]:text-muted-foreground">
            <TableHead>序号</TableHead>
            {squads && <TableHead>编组</TableHead>}
            <TableHead>状态</TableHead>
            <TableHead className="text-right">生命值</TableHead>
            <TableHead className="text-right">地图位置</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entities.map(({ id, health, status, squad, position: [x, y] }, index) => (
            <TableRow key={id}>
              <TableCell className="text-muted-foreground">{index + 1}</TableCell>
              {squads && <TableCell>{squads.find(group => group.id === squad)?.name ?? '未编组'}</TableCell>}
              <TableCell className="whitespace-normal">{status}</TableCell>
              <TableCell className={'text-right ' + (health < 100 ? 'text-warning' : '')}>{health}%</TableCell>
              <TableCell className="text-right">
                {Math.round(x)}%, {Math.round(y)}%
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </details>
  );
}

function groupByName(entities: Entity[]) {
  const groups = new Map<string, Entity[]>();
  for (const entity of entities) {
    const group = groups.get(entity.name);
    if (group) group.push(entity);
    else groups.set(entity.name, [entity]);
  }
  return groups;
}

export function FieldData({ field }: { field: Field }) {
  const [kind, setKind] = useState<Entity['kind']>('unit');
  const [side, setSide] = useState('both');
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  return (
    <section aria-label="战场数据" className="mx-auto max-w-screen-2xl">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div role="group" aria-label="类型" className="mr-auto flex gap-1">
          {(['unit', 'building'] as const).map(key => (
            <Button key={key} variant="ghost" size="sm" aria-pressed={key === kind} onClick={() => setKind(key)}>
              {categories[key]}
            </Button>
          ))}
        </div>
        <select
          aria-label="阵营"
          value={side}
          onChange={event => setSide(event.target.value)}
          className="field h-9 w-auto py-0"
        >
          <option value="both">双方</option>
          <option value="friendly">我方</option>
          <option value="enemy">可见敌方</option>
        </select>
        <div className="relative w-full sm:w-60">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <input
            aria-label="按名称搜索"
            placeholder="按名称搜索"
            value={query}
            onChange={event => setQuery(event.target.value)}
            className="field h-9 px-9 py-0 placeholder:text-muted-foreground"
          />
          {query && (
            <Button
              aria-label="清空搜索"
              size="icon"
              variant="ghost"
              className="absolute top-0 right-0"
              onClick={() => setQuery('')}
            >
              <X />
            </Button>
          )}
        </div>
      </div>
      <div className={side === 'both' ? 'grid gap-7 md:grid-cols-2 lg:gap-10' : ''}>
        {(['friendly', 'enemy'] as const).map(key => {
          if (side !== 'both' && side !== key) return null;
          const entities = field[key].filter(
            entity => entity.kind === kind && entity.name.toLowerCase().includes(search),
          );
          const groups = groupByName(entities);
          const squads = key === 'friendly' && kind === 'unit' ? field.squads : undefined;
          const title = sides[key] + categories[kind];
          return (
            <section key={key} aria-label={title} className="min-w-0">
              <h2 className="mb-3 flex items-baseline gap-2 text-base font-semibold">
                {title}
                <span className={key === 'friendly' ? 'text-primary' : 'text-warning'}>{entities.length}</span>
              </h2>
              {groups.size ? (
                <>
                  <div className={columns + ' subtle border-b border-border pb-2'}>
                    <span className="text-left">名称</span>
                    <span>受损</span>
                    <span>总数</span>
                  </div>
                  <div className="rows">
                    {Array.from(groups, ([name, items]) => (
                      <EntityDetails key={name} entities={items} squads={squads} />
                    ))}
                  </div>
                </>
              ) : (
                <p role="status" className="subtle border-t border-border py-5">
                  {search ? '没有匹配的' + categories[kind] : '暂无' + title}
                </p>
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
}
