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
                // A cached sighting cannot confirm the current pose or weapon state.
                if unit.local_visibility.is_none() {
                    unit.pose = None;
                    unit.weapon_mode = None;
                    unit.object.veterancy = None;
                    unit.object.shrunk = None;
                    unit.object.no_attack = None;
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
    use crate::native::mapping::enemy_unit_telemetry;
    use ra3_agent_game::{Faction, TargetUnitKind, Unit, WorldObject};

    fn enemy(id: u32, local_visibility: Option<Visibility>) -> EnemyUnits {
        EnemyUnits {
            id,
            color: None,
            faction: Some(Faction::Soviet),
            unit_count: 1,
            units: vec![Unit {
                object_id: 23,
                faction: Faction::Soviet,
                pose: Some(ra3_agent_game::UnitPose {
                    facing: Some(-0.5),
                    over_water: false,
                    submerged: None,
                    airborne: Some(false),
                }),
                object: WorldObject {
                    template_hash: 0x19ab_11af,
                    name: "动员兵",
                    position: [0.0; 3],
                    health: None,
                    veterancy: Some(2),
                    shrunk: Some(false),
                    no_attack: Some(false),
                },
                local_visibility,
                weapon_mode: Some("步枪"),
                native_control: None,
                target_kind: Some(TargetUnitKind::Infantry),
                containment: None,
                container_id: None,
                can_unload: false,
            }],
            structures: Default::default(),
        }
    }

    #[test]
    fn unknown_and_hidden_enemies_are_not_published_as_targets() {
        let mut visibility = EnemyVisibility::default();
        let start = Instant::now();
        let mut published = |delay, sighting| {
            let mut sample = [enemy(4, sighting)];
            visibility.update(&mut sample, start + Duration::from_millis(delay));
            enemy_unit_telemetry(sample[0].units.pop().unwrap())
        };
        let cannot_target = |unit: crate::api::telemetry::Unit| {
            assert!(unit.pose.is_none());
            assert!(unit.observation_id.is_none());
            assert!(unit.target_kind.is_none());
            assert!(unit.target_id.is_none());
        };
        cannot_target(published(0, None));
        assert_eq!(
            published(100, Some(Visibility::Visible)).target_id,
            Some(23)
        );
        let cached = published(499, None);
        assert_eq!(cached.target_id, Some(23));
        assert!(cached.pose.is_none());
        assert_eq!(cached.weapon_mode, None);
        assert_eq!(cached.object.veterancy, None);
        assert_eq!(cached.object.shrunk, None);
        assert_eq!(cached.object.no_attack, None);
        cannot_target(published(500, None));
        assert_eq!(
            published(600, Some(Visibility::Visible)).target_id,
            Some(23)
        );
        cannot_target(published(601, Some(Visibility::Hidden)));
    }

    #[tokio::test]
    async fn enemy_aircraft_targets_are_serialized_only_when_visible() {
        use axum::{Json, body::to_bytes, response::IntoResponse};
        for sighting in [Some(Visibility::Visible), Some(Visibility::Hidden), None] {
            let mut plane = enemy(4, sighting).units.pop().unwrap();
            plane.object.template_hash = 0x7F54_CED1;
            plane.object.name = "米格战斗机";
            plane.target_kind = Some(TargetUnitKind::Aircraft);
            plane.pose.as_mut().unwrap().airborne = Some(true);
            let body = Json(enemy_unit_telemetry(plane))
                .into_response()
                .into_body();
            let bytes = to_bytes(body, 4096).await.unwrap();
            let json = std::str::from_utf8(&bytes).unwrap();
            if sighting == Some(Visibility::Visible) {
                assert!(json.contains(r#""targetKind":"aircraft""#));
                assert!(json.contains(r#""targetId":23"#));
                assert!(json.contains(r#""veterancy":2"#));
                assert!(json.contains(r#""shrunk":false"#));
                assert!(json.contains(r#""noAttack":false"#));
                assert!(json.contains(r#""weaponMode":"步枪""#));
                assert!(json.contains(r#""facing":-0.5"#));
                assert!(json.contains(r#""overWater":false"#));
                assert!(json.contains(r#""airborne":true"#));
                assert!(!json.contains("submerged"));
            } else {
                assert!(!json.contains("targetKind"));
                assert!(!json.contains("targetId"));
                assert!(!json.contains("veterancy"));
                assert!(!json.contains("shrunk"));
                assert!(!json.contains("noAttack"));
                assert!(json.contains(r#""weaponMode":null"#));
                assert!(!json.contains("facing"));
                assert!(!json.contains("overWater"));
                assert!(!json.contains("airborne"));
            }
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
