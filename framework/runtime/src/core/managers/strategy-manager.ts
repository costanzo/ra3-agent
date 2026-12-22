import type { StrategyProfile } from '../contracts';

export class StrategyManager {
  private readonly selected: StrategyProfile;
  private readonly profiles = new Map<string, StrategyProfile>();

  constructor(profiles: readonly StrategyProfile[], selectedId: string) {
    for (const profile of profiles) {
      if (this.profiles.has(profile.id)) throw new Error(`Duplicate Agent strategy: ${profile.id}`);
      this.profiles.set(profile.id, profile);
    }
    const selected = this.profiles.get(selectedId);
    if (!selected) throw new Error(`Unknown Agent strategy: ${selectedId}`);
    this.selected = selected;
  }

  has(id: string): boolean {
    return this.profiles.has(id);
  }

  startMatch(matchId: string, strategyId = this.selected.id) {
    const profile = this.profiles.get(strategyId);
    if (!profile) throw new Error(`Unknown Agent strategy: ${strategyId}`);
    const { id, version } = profile;
    return { strategy: { id, version }, policies: profile.create(matchId) };
  }
}
