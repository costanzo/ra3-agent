import type { Snapshot } from './index';

export const alliedProtocols = {
  advancedAeronautics: 0xdd6c4c5b,
  highTechnology: 0x3911b2a0,
  surveillanceSweep: 0x0a255943,
} as const;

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
}

const supported = new Set<number>(Object.values(alliedProtocols));

export function protocolName(id: number) {
  switch (id) {
    case alliedProtocols.advancedAeronautics:
      return '先进航空学';
    case alliedProtocols.highTechnology:
      return '高科技';
    case alliedProtocols.surveillanceSweep:
      return '侦察扫描';
    default:
      return String(id);
  }
}

export function canSelectProtocol(input: ProtocolView & Pick<Snapshot, 'source'>, id: number) {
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
