import type { Snapshot } from './index';

import { catalog, gameCatalog } from './catalog';
import type { OpeningProtocols } from './generated/catalog';
export const alliedProtocols: OpeningProtocols = Object.freeze(
  Object.fromEntries(gameCatalog.protocols.flatMap(p => (p.opening ? [[p.opening, Number(p.id)]] : []))),
) as OpeningProtocols;

export interface SelectedProtocol {
  readonly id: number;
  readonly name: string;
  readonly state: 'active' | 'passive' | 'superseded' | 'cooling_down';
  readonly cooldownSeconds?: number;
}

export interface ProtocolView {
  readonly protocolPoints?: number;
  /** Owned by the local player. Omission means unreadable, not empty. */
  readonly protocols?: readonly SelectedProtocol[];
  /** One-point purchases currently offered by the launcher. */
  readonly selectableProtocols?: readonly number[];
  /** Ready, untargeted Demo activations. Absent when unsupported or unreadable. */
  readonly activatableProtocols?: readonly number[];
}

const supported = new Set<number>(Object.values(alliedProtocols));
type ProtocolInput = ProtocolView & Pick<Snapshot, 'source'>;

export function protocolName(id: number) {
  return catalog.protocol(id)?.name ?? String(id);
}

export function canSelectProtocol(input: ProtocolInput, id: number) {
  return (
    input.source === 'native' &&
    supported.has(id) &&
    Number.isSafeInteger(input.protocolPoints) &&
    (input.protocolPoints ?? 0) > 0 &&
    input.selectableProtocols?.includes(id) === true &&
    input.protocols?.some(tech => tech.id === id) === false
  );
}

/** Purchase one supported protocol. Active powers are not cast by this action. */
export function selectProtocol(input: Snapshot, protocolId: number) {
  if (canSelectProtocol(input, protocolId)) return { type: 'select_protocol', protocolId } as const;
}

export function demoProtocolReady(owned: ProtocolView['protocols'], id: number) {
  const rows = owned?.filter(p => p.id === id);
  return (
    catalog.protocol(id)?.active === true &&
    rows?.length === 1 &&
    rows[0].state === 'active' &&
    (rows[0].cooldownSeconds === undefined || rows[0].cooldownSeconds === 0)
  );
}

export function canActivateProtocol(input: ProtocolInput, id: number) {
  return (
    input.source === 'demo' &&
    input.activatableProtocols?.includes(id) === true &&
    demoProtocolReady(input.protocols, id)
  );
}

/** Demo only. The Bridge simulates cooldown, without a target or a battlefield effect. */
export function activateProtocol(input: Snapshot, protocolId: number) {
  if (canActivateProtocol(input, protocolId)) return { type: 'activate_protocol', protocolId } as const;
}

/** Static metadata and selected state may be known even when no order can be issued. */
export function protocolDetails(input: ProtocolInput, id: number) {
  return {
    definition: catalog.protocol(id),
    selected: input.protocols?.find(p => p.id === id),
    canSelect: canSelectProtocol(input, id),
    canActivate: canActivateProtocol(input, id),
  } as const;
}
