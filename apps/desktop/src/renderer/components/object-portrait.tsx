import { useState } from 'react';
import buildingPortraits from '../../../assets/building-portrait-map.json';
import unitPortraits from '../../../assets/unit-portrait-map.json';

declare const __PORTRAIT_URLS__: Record<string, string>;

const portraitNames = new Map(
  Object.entries({ ...unitPortraits, ...buildingPortraits }).map(([typeId, name]) => [typeId.toLowerCase(), name]),
);
const portraitUrls = new Map(Object.entries(__PORTRAIT_URLS__));

export function ObjectPortrait({ typeId, showPlaceholder = false }: { typeId: string; showPlaceholder?: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const name = portraitNames.get(typeId.toLowerCase());
  if (!name && !showPlaceholder) return null;

  const url = name && portraitUrls.get(name);
  return (
    <span className="object-portrait" aria-hidden="true">
      {url && url !== failedUrl ? (
        <img src={url} alt="" onError={() => setFailedUrl(url)} />
      ) : (
        <span className="object-portrait-placeholder" />
      )}
    </span>
  );
}
