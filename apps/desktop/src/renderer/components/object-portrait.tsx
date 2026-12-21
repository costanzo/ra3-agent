import { useState } from 'react';
import { portraitName } from '@/lib/portrait';

declare const __PORTRAIT_URLS__: Record<string, string>;

const portraitUrls = new Map(Object.entries(__PORTRAIT_URLS__));

export function ObjectPortrait({
  typeId,
  weaponMode,
  showPlaceholder = false,
}: {
  typeId: string;
  weaponMode?: string | null;
  showPlaceholder?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const name = portraitName(typeId, weaponMode);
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
