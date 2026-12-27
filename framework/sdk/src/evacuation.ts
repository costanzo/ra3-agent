import type { Snapshot } from './index';

/** A native unload order affects every passenger of this transport or garrison. */
export interface Evacuation {
  readonly containerId: string;
  readonly containment: 'transported' | 'garrisoned';
  readonly passengers: readonly { readonly id: string; readonly typeId: string }[];
  readonly available: boolean;
}

/** Use a passenger ID to unload its entire container. No move or attack handle is granted. */
export function evacuate(snapshot: Snapshot, unitId: string) {
  if (snapshot.source !== 'native') return;
  const group = snapshot.evacuations?.find(item => item.passengers.some(p => p.id === unitId));
  if (
    !group?.available ||
    snapshot.manualUnits?.includes(group.containerId) ||
    group.passengers.some(p => snapshot.manualUnits?.includes(p.id))
  )
    return;
  return { type: 'evacuate', unitId } as const;
}
