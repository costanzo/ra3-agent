export type ConstructionKind = 'power_plant' | 'barracks' | 'refinery';
export type WorldPoint = Readonly<{ x: number; y: number; z: number }>;

export interface OpeningStep {
  readonly kind: ConstructionKind;
  readonly name: string;
}

export interface OpeningPlan {
  readonly yardId: string;
  readonly locations: Readonly<Partial<Record<ConstructionKind, WorldPoint>>>;
}
