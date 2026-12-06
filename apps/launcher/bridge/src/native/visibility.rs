use ra3_agent_game::{EnemyUnits, Visibility};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

// A shroud update can leave a unit's visibility unset for a few captures.
const RECOMPUTE_GRACE: Duration = Duration::from_millis(400);

#[derive(Default)]
pub(super) struct EnemyVisibility {
    confirmed: HashMap<(u32, u32), (Visibility, Instant)>,
}

impl EnemyVisibility {
    pub(super) fn update(&mut self, enemies: &mut [EnemyUnits], now: Instant) {
        let previous = std::mem::take(&mut self.confirmed);
        for enemy in enemies {
            for unit in &mut enemy.units {
                if matches!(unit.object_id, 0 | u32::MAX) {
                    continue;
                }
                let key = (enemy.id, unit.object_id);
                let confirmed =
                    unit.local_visibility
                        .map(|visibility| (visibility, now))
                        .or_else(|| {
                            previous.get(&key).copied().filter(|(_, observed)| {
                                now.duration_since(*observed) < RECOMPUTE_GRACE
                            })
                        });
                if let Some((visibility, observed)) = confirmed {
                    unit.local_visibility = Some(visibility);
                    self.confirmed.insert(key, (visibility, observed));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ra3_agent_game::{Faction, Unit, WorldObject};

    fn enemy(id: u32, local_visibility: Option<Visibility>) -> EnemyUnits {
        EnemyUnits {
            id,
            color: None,
            faction: Some(Faction::Soviet),
            unit_count: 1,
            units: vec![Unit {
                object_id: 23,
                faction: Faction::Soviet,
                object: WorldObject {
                    template_hash: 0x19ab_11af,
                    name: "动员兵",
                    position: [0.0; 3],
                    health: None,
                },
                local_visibility,
                weapon_mode: None,
                native_control: None,
                target_kind: None,
                containment: None,
                container_id: None,
                can_unload: false,
            }],
            structures: Default::default(),
        }
    }

    #[test]
    fn preserves_last_confirmed_visibility_only_within_grace() {
        let mut visibility = EnemyVisibility::default();
        let start = Instant::now();
        visibility.update(&mut [enemy(4, Some(Visibility::Visible))], start);

        for delay in [100, 200, 300] {
            let mut sample = [enemy(4, None)];
            visibility.update(&mut sample, start + Duration::from_millis(delay));
            assert_eq!(
                sample[0].units[0].local_visibility,
                Some(Visibility::Visible)
            );
        }

        let mut sample = [enemy(4, None)];
        visibility.update(&mut sample, start + RECOMPUTE_GRACE);
        assert_eq!(sample[0].units[0].local_visibility, None);
    }

    #[test]
    fn applies_confirmed_changes_immediately_and_forgets_missing_units() {
        let mut visibility = EnemyVisibility::default();
        let start = Instant::now();
        visibility.update(&mut [enemy(4, Some(Visibility::Visible))], start);

        let mut sample = [enemy(4, Some(Visibility::Hidden)), enemy(5, None)];
        visibility.update(&mut sample, start + Duration::from_millis(100));
        assert_eq!(
            sample[0].units[0].local_visibility,
            Some(Visibility::Hidden)
        );
        assert_eq!(sample[1].units[0].local_visibility, None);

        let mut sample = [enemy(4, None)];
        visibility.update(&mut sample, start + Duration::from_millis(200));
        assert_eq!(
            sample[0].units[0].local_visibility,
            Some(Visibility::Hidden)
        );

        visibility.update(&mut [], start + Duration::from_millis(250));
        let mut sample = [enemy(4, None)];
        visibility.update(&mut sample, start + Duration::from_millis(300));
        assert_eq!(sample[0].units[0].local_visibility, None);
    }
}
