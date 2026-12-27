use super::{
    mapping::{building, enemy_unit_telemetry, player_telemetry, rgb_hex},
    visibility::EnemyVisibility,
};
use crate::{
    api::telemetry::{CaptureState, EnemyTelemetry, GamePhase, Player, Power, Telemetry},
    state::{CaptureTime, GameState},
};
use ra3_agent_game::{LocalMatch, MatchUnits, Observation};

#[derive(Default)]
pub(super) struct MatchCapture {
    pub current: Option<LocalMatch>,
    source_key: u64,
    reported_unit_error: bool,
    enemy_visibility: EnemyVisibility,
}

impl MatchCapture {
    pub fn reset(&mut self) {
        // Never reuse a key. A terrain read may still be finishing on a worker.
        self.current = None;
        self.reported_unit_error = false;
        self.enemy_visibility = EnemyVisibility::default();
    }

    pub fn apply(
        &mut self,
        state: &GameState,
        observation: Observation,
        captured: CaptureTime,
        load_map: impl FnOnce(u64, &LocalMatch),
    ) -> CaptureState {
        let Observation::InMatch {
            player: current,
            color,
            faction,
            credits,
            power,
            protocol_points,
            protocols,
            selectable_protocols,
            units,
        } = observation
        else {
            self.reset();
            state.set_phase(if matches!(observation, Observation::Menu) {
                GamePhase::Menu
            } else {
                GamePhase::Loading
            });
            return CaptureState::Observed;
        };
        let player_id = current.player_id;
        let new_match = self.current.as_ref() != Some(&current);
        if new_match {
            self.reset();
            self.source_key += 1;
        }
        state.begin_match(self.source_key, player_id, credits);
        if new_match {
            load_map(self.source_key, &current);
            self.current = Some(current);
        }

        let mut sample = match units {
            Ok(sample) => sample,
            Err(error) => {
                if !self.reported_unit_error {
                    eprintln!("cannot read native RA3 units: {error}");
                    self.reported_unit_error = true;
                }
                return CaptureState::ReadFailed;
            }
        };
        self.reported_unit_error = false;
        self.enemy_visibility.update(
            sample.enemies.as_deref_mut().unwrap_or_default(),
            captured.instant,
        );
        let local = Player {
            id: player_id,
            color: rgb_hex(color),
            faction: faction.map(Into::into),
            credits,
            power: power.map(Power::from),
            protocol_points,
            selectable_protocols,
            protocols: protocols.map(|items| items.into_iter().map(Into::into).collect()),
        };
        state.publish_at(self.source_key, telemetry(local, sample), captured);
        CaptureState::Observed
    }
}

fn telemetry(player: Player, sample: MatchUnits) -> Telemetry {
    Telemetry {
        local: player_telemetry(player, sample.local, true),
        allies: sample.allies.map(|allies| {
            allies
                .into_iter()
                .map(|ally| {
                    player_telemetry(
                        Player {
                            id: ally.id,
                            color: rgb_hex(ally.color),
                            faction: ally.faction.map(Into::into),
                            credits: ally.credits,
                            power: ally.power.map(Power::from),
                            protocol_points: ally.protocol_points,
                            selectable_protocols: None,
                            protocols: ally
                                .protocols
                                .map(|items| items.into_iter().map(Into::into).collect()),
                        },
                        ally.units,
                        false,
                    )
                })
                .collect()
        }),
        enemies: sample.enemies.map(|enemies| {
            enemies
                .into_iter()
                .map(|enemy| EnemyTelemetry {
                    player_id: enemy.id,
                    color: rgb_hex(enemy.color),
                    faction: enemy.faction.map(Into::into),
                    unit_count: enemy.unit_count,
                    units: enemy.units.into_iter().map(enemy_unit_telemetry).collect(),
                    building_count: enemy.structures.count,
                    buildings: enemy
                        .structures
                        .buildings
                        .into_iter()
                        .map(|item| building(item, true))
                        .collect(),
                })
                .collect()
        }),
        map_building_count: sample.map_structures.count,
        navigation_grid: None,
        map_buildings: sample
            .map_structures
            .buildings
            .into_iter()
            .map(|item| building(item, false))
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::telemetry::Source;
    use ra3_agent_game::EnemyUnits;

    #[test]
    fn menu_and_loading_drop_the_previous_match_without_reading_terrain() {
        let state = GameState::new(Source::Native);
        let mut capture = MatchCapture::default();
        for (observation, phase) in [
            (Observation::Loading, GamePhase::Loading),
            (Observation::Menu, GamePhase::Menu),
        ] {
            state.begin_match(1, 1, None);
            capture.apply(&state, observation, CaptureTime::now(), |_, _| {
                panic!("no match")
            });
            assert!(state.status().game_phase == phase);
            assert!(state.match_id().is_none());
        }
    }

    #[test]
    fn unavailable_and_empty_rosters_are_distinct_in_the_published_sample() {
        let player = Player {
            id: 1,
            color: None,
            faction: None,
            credits: Some(2000),
            power: None,
            protocol_points: None,
            selectable_protocols: None,
            protocols: None,
        };
        let data = telemetry(
            player,
            MatchUnits {
                local: Default::default(),
                allies: None,
                enemies: Some(vec![EnemyUnits {
                    id: 2,
                    color: Some(0x1020ab),
                    faction: None,
                    unit_count: 0,
                    units: vec![],
                    structures: Default::default(),
                }]),
                map_structures: Default::default(),
            },
        );
        assert_eq!(data.local.player.credits, Some(2000));
        assert!(data.local.unit_roster.unwrap().is_empty());
        assert!(data.allies.is_none());
        let enemies = data.enemies.unwrap();
        assert!(enemies[0].units.is_empty());
        assert_eq!(enemies[0].color.as_deref(), Some("#1020AB"));
    }
}
