import type { AgentManager, ObservedProtocol, ReadyFrame } from '../contracts';

export class AbilityManager implements AgentManager {
  readonly id = 'abilities';
  private protocols?: ReadonlyMap<number, ObservedProtocol>;
  private points?: number;

  onSnapshot({ world }: ReadyFrame): void {
    this.protocols = world.protocols && new Map(world.protocols.map(protocol => [protocol.id, protocol]));
    this.points = world.protocolPoints;
  }

  get protocolPoints(): number | undefined {
    return this.points;
  }

  protocol(id: number): ObservedProtocol | undefined {
    return this.protocols?.get(id);
  }

  activeProtocols(): readonly ObservedProtocol[] | undefined {
    if (this.protocols) return [...this.protocols.values()].filter(protocol => protocol.state === 'active');
  }
}
