import { displayMap, mapLabel } from '@/lib/map-label';

export function MapName({ value, bilingual = false }: { value: string; bilingual?: boolean }) {
  const { english, title } = mapLabel(value);
  const name = displayMap(value);
  return (
    <span className="map-name" title={title}>
      {name}
      {bilingual && english && english !== name && <small lang="en">{english}</small>}
    </span>
  );
}
