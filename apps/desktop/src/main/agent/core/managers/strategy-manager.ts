import type { StrategyProfile } from '../contracts';

export class StrategyManager {
  private readonly selected: StrategyProfile;

  constructor(profiles: readonly StrategyProfile[], selectedId: string) {
    const registry = new Map<string, StrategyProfile>();
    for (const profile of profiles) {
      if (registry.has(profile.id)) throw new Error(`Duplicate Agent strategy: ${profile.id}`);
      registry.set(profile.id, profile);
    }
    const selected = registry.get(selectedId);
    if (!selected) throw new Error(`Unknown Agent strategy: ${selectedId}`);
    this.selected = selected;
  }

  startMatch(matchId: string) {
    const { id, version } = this.selected;
    return { strategy: { id, version }, policies: this.selected.create(matchId) };
  }
}
