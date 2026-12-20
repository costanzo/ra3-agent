import type { ComponentType } from 'react';

export type Choice = { id: string; label: string };
type Choices = readonly [Choice, ...Choice[]];
export type Route = {
  prototype: string;
  version: string;
  scene: string;
  params: Record<string, string>;
};

export type PreviewProps = Pick<Route, 'version' | 'scene' | 'params'> & {
  change: (patch: Partial<Pick<Route, 'scene' | 'params'>>) => void;
};

export type Prototype = Choice & {
  versions: Choices;
  scenes: Choices;
  Preview: ComponentType<PreviewProps>;
};

export function parseRoute(catalog: readonly Prototype[], hash: string): Route {
  const [path, query] = hash.replace(/^#\/?/, '').split('?');
  const [id, version, scene] = path.split('/');
  const prototype = catalog.find(entry => entry.id === id) ?? catalog[0];
  const match = (choices: Choices, value: string) =>
    (prototype.id === id && choices.find(choice => choice.id === value)?.id) || choices[0].id;
  return {
    prototype: prototype.id,
    version: match(prototype.versions, version),
    scene: match(prototype.scenes, scene),
    params: prototype.id === id ? Object.fromEntries(new URLSearchParams(query)) : {},
  };
}

export function formatRoute({ prototype, version, scene, params }: Route) {
  const query = new URLSearchParams(params).toString();
  return `#/${prototype}/${version}/${scene}${query ? '?' + query : ''}`;
}
