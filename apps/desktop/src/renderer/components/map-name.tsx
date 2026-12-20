import { mapLabel } from '@/lib/map-label';

export function MapName({ value, bilingual = false }: { value: string; bilingual?: boolean }) {
  const { name, english, title } = mapLabel(value);
  return (
    <span className="map-name" title={title}>
      {name}
      {bilingual && english && <small lang="en">{english}</small>}
    </span>
  );
}
