pub(crate) mod capture;
mod production;
mod units;

use crate::{
    api::{
        hud,
        orders::{Error, Receipt},
        production as production_api, sound,
        telemetry::{PlayerTelemetry, ProtocolState, TargetUnitKind, Telemetry, Visibility},
        unit_command,
    },
    state::GameState,
};
use production::DemoProduction;
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use units::DemoUnits;
use uuid::Uuid;

#[derive(Default)]
struct Simulation {
    match_id: Option<Uuid>,
    production: DemoProduction,
    units: DemoUnits,
    protocol_cooldowns: HashMap<u32, Instant>,
    evacuated: HashSet<String>,
    enemy_health: HashMap<(u32, String), f32>,
}

pub(crate) struct DemoBackend {
    state: Arc<GameState>,
    simulation: Mutex<Simulation>,
}

impl DemoBackend {
    pub(crate) fn new(state: Arc<GameState>) -> Self {
        Self {
            state,
            simulation: Mutex::new(Simulation::default()),
        }
    }

    pub(crate) fn publish(&self, source_key: u64, telemetry: Telemetry) {
        let mut simulation = self.simulation.lock().expect("demo simulation");
        self.state
            .publish_with(source_key, telemetry, |match_id, advance, telemetry| {
                if simulation.match_id != Some(match_id) {
                    *simulation = Simulation {
                        match_id: Some(match_id),
                        ..Simulation::default()
                    };
                }
                simulation.production.tick(telemetry, advance);
                simulation.units.apply(&mut telemetry.local.units);
                simulation.apply_hud_state(&mut telemetry.local);
                simulation.apply_enemy_health(telemetry);
            });
    }

    pub(crate) fn order_unit(&self, order: unit_command::Order) -> Result<Receipt, Error> {
        match order.action {
            unit_command::Action::Attack {
                player_id,
                target_id,
            } => {
                let mut simulation = self.simulation.lock().expect("demo simulation");
                let sequence = self.state.update_telemetry(order.match_id, |telemetry| {
                    simulation.attack(telemetry, &order.unit_id, player_id, &target_id)
                })?;
                Ok(Receipt { sequence })
            }
            action => self.apply_order(order.match_id, |simulation, player| {
                simulation
                    .units
                    .order(&mut player.units, order.unit_id, action)
            }),
        }
    }

    pub(crate) fn order_production(&self, order: production_api::Order) -> Result<Receipt, Error> {
        self.apply_order(order.match_id, |simulation, player| {
            let building = player
                .buildings
                .iter_mut()
                .find(|building| building.instance_id.as_deref() == Some(&order.building_id))
                .ok_or(Error::BuildingUnavailable)?;
            simulation.production.order(building, order.action)
        })
    }

    pub(crate) fn order_hud(&self, order: hud::Order) -> Result<Receipt, Error> {
        self.apply_order(order.match_id, |simulation, player| {
            match order.action {
                hud::Action::ActivateProtocol { protocol_id, .. } => {
                    let active = player.player.protocols.iter().flatten().any(|protocol| {
                        protocol.id == protocol_id && protocol.state == ProtocolState::Active
                    });
                    if !active {
                        return Err(Error::ProtocolUnavailable);
                    }
                    simulation
                        .protocol_cooldowns
                        .insert(protocol_id, Instant::now() + Duration::from_secs(12));
                }
                hud::Action::Evacuate { unit_id, .. } => {
                    let contained = player.units.iter().any(|unit| {
                        unit.containment.is_some()
                            && unit
                                .control
                                .as_ref()
                                .is_some_and(|control| control.instance_id == unit_id)
                    });
                    if !contained {
                        return Err(Error::NotContained);
                    }
                    simulation.evacuated.insert(unit_id);
                }
            }
            simulation.apply_hud_state(player);
            Ok(())
        })
    }

    fn apply_order(
        &self,
        match_id: Uuid,
        apply: impl FnOnce(&mut Simulation, &mut PlayerTelemetry) -> Result<(), Error>,
    ) -> Result<Receipt, Error> {
        // Both command application and publication acquire simulation before GameState.
        let mut simulation = self.simulation.lock().expect("demo simulation");
        let sequence = self
            .state
            .update_snapshot(match_id, |player| apply(&mut simulation, player))?;
        Ok(Receipt { sequence })
    }

    pub(crate) fn set_sound(
        &self,
        settings: sound::Settings,
    ) -> Result<sound::Status, sound::Error> {
        let _simulation = self.simulation.lock().expect("demo simulation");
        let sound::Status::Ready { session_id, .. } = self.state.sound() else {
            return Err(sound::Error::Unavailable);
        };
        if session_id != settings.session_id {
            return Err(sound::Error::SessionChanged);
        }
        let status = sound::Status::demo(session_id, settings.background_enabled);
        self.state.set_sound(status);
        Ok(status)
    }
}

impl Simulation {
    fn attack(
        &mut self,
        telemetry: &mut Telemetry,
        unit_id: &str,
        player_id: u32,
        target_id: &str,
    ) -> Result<(), Error> {
        let attacker = telemetry
            .local
            .units
            .iter()
            .find(|unit| {
                unit.containment.is_none()
                    && unit
                        .object
                        .health
                        .as_ref()
                        .is_some_and(|health| health.current > 0.0)
                    && unit
                        .control
                        .as_ref()
                        .is_some_and(|control| control.instance_id == unit_id)
            })
            .ok_or(Error::UnitUnavailable)?;
        let target = telemetry
            .enemies
            .iter_mut()
            .flatten()
            .find(|enemy| enemy.player_id == player_id)
            .and_then(|enemy| {
                enemy.units.iter_mut().find(|unit| {
                    unit.observation_id.as_deref() == Some(target_id)
                        && matches!(unit.local_visibility, Some(Visibility::Visible))
                        && unit.containment.is_none()
                })
            })
            .ok_or(Error::UnitUnavailable)?;
        let (range, damage) = match attacker.object.type_id.as_str() {
            "Peacekeeper" => (160.0, 24.0),
            "JavelinSoldier" => (225.0, 56.0),
            "AttackDog" if target.target_kind == Some(TargetUnitKind::Infantry) => (90.0, 75.0),
            _ => return Err(Error::UnitUnavailable),
        };
        let a = &attacker.object.position;
        let b = &target.object.position;
        if (a.x - b.x).hypot(a.y - b.y) > range {
            return Err(Error::InvalidPoint);
        }
        let health = target
            .object
            .health
            .as_mut()
            .filter(|health| health.current > 0.0)
            .ok_or(Error::UnitUnavailable)?;
        health.current = (health.current - damage).max(0.0);
        self.enemy_health
            .insert((player_id, target_id.into()), health.current);
        Ok(())
    }

    fn apply_enemy_health(&self, telemetry: &mut Telemetry) {
        for enemy in telemetry.enemies.iter_mut().flatten() {
            for unit in &mut enemy.units {
                let (Some(id), Some(health)) = (&unit.observation_id, &mut unit.object.health)
                else {
                    continue;
                };
                if let Some(current) = self.enemy_health.get(&(enemy.player_id, id.clone())) {
                    health.current = *current;
                }
            }
        }
    }

    fn apply_hud_state(&self, player: &mut PlayerTelemetry) {
        let now = Instant::now();
        for protocol in player.player.protocols.iter_mut().flatten() {
            if let Some(ready) = self.protocol_cooldowns.get(&protocol.id) {
                let remaining = ready.saturating_duration_since(now);
                if !remaining.is_zero() {
                    protocol.state = ProtocolState::CoolingDown;
                    protocol.cooldown_seconds = Some(remaining.as_millis().div_ceil(1_000) as u32);
                }
            }
        }
        for unit in &mut player.units {
            if unit
                .control
                .as_ref()
                .is_some_and(|control| self.evacuated.contains(&control.instance_id))
            {
                unit.containment = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{
        telemetry::{GamePhase, Source},
        unit_command::{Action, Direction, Movement},
    };
    use std::{sync::Barrier, thread};

    #[cfg(windows)]
    #[test]
    fn native_evacuation_requires_a_supported_container_on_the_current_passenger() {
        use crate::commands::{Reason, validation::prepare_hud};

        let state = GameState::new(Source::Native);
        state.begin_match(1, 2, None);
        let id = state.match_id().unwrap();
        let evacuate = |unit: u32| {
            prepare_hud(
                &state,
                id,
                hud::Action::Evacuate {
                    unit_id: unit.to_string(),
                },
            )
        };
        let mut sample = capture::demo_sample(5000);
        sample.local.units[0].native_id = Some(40);
        let passenger = &mut sample.local.units[1];
        passenger.native_id = Some(41);
        passenger.containment = Some("garrisoned");
        passenger.unload_container_id = Some(77);
        state.publish(1, sample);
        assert_eq!(evacuate(41).unwrap(), 77);
        assert!(matches!(evacuate(40), Err(Reason::NotContained)));
        assert!(matches!(evacuate(77), Err(Reason::NotContained)));

        let mut next = capture::demo_sample(5100);
        next.local.units[1].native_id = Some(41);
        next.local.units[1].containment = Some("garrisoned");
        state.publish(1, next);
        assert!(matches!(evacuate(41), Err(Reason::CommandUnavailable)));
        assert!(matches!(
            prepare_hud(&state, id, hud::Action::ActivateProtocol { protocol_id: 1 }),
            Err(Reason::UnsupportedSource)
        ));
    }

    #[cfg(windows)]
    #[test]
    fn native_attack_rechecks_the_current_attacker_owner_target_and_range() {
        use crate::api::telemetry::{EnemyTelemetry, Unit};
        use crate::commands::{Reason, validation::validate_unit};
        use ra3_agent_game::UnitOrder;

        let state = GameState::new(Source::Native);
        state.begin_match(1, 2, None);
        let id = state.match_id().unwrap();
        let attack = |player_id, target_id, building| {
            validate_unit(
                &state,
                id,
                40,
                &mut UnitOrder::Attack {
                    player_id,
                    target_id,
                    building,
                },
            )
        };
        let mut sample = capture::demo_sample(5000);
        let attacker = &mut sample.local.units[0];
        attacker.native_id = Some(40);
        attacker.native_control = Some(unit_command::NativeCapabilities {
            direct_attack: Some(true),
            stance: None,
            mode: None,
            abilities: vec![],
        });
        attacker.object.type_id = "0x9C5D3BB8".into();
        let owner = &mut sample.enemies.as_mut().unwrap()[0];
        let enemy = &mut owner.units[0];
        enemy.target_id = Some(261);
        enemy.observation_id = Some("261".into());
        enemy.object.position = attacker.object.position.clone();
        enemy.object.position.x += 195.;
        let building = &mut owner.buildings[0];
        building.instance_id = Some("262".into());
        building.object.position = enemy.object.position.clone();
        state.publish(1, sample.clone());
        attack(5, 261, false).unwrap();
        attack(5, 262, true).unwrap();
        for (player_id, target_id, building) in [
            (2, 261, false),
            (3, 262, true),
            (5, 261, true),
            (5, 262, false),
            (5, 0, false),
            (5, u32::MAX, true),
            (5, 40, false),
        ] {
            assert!(matches!(
                attack(player_id, target_id, building),
                Err(Reason::TargetUnavailable)
            ));
        }
        let change = |edit: fn(&mut Unit, &mut EnemyTelemetry)| {
            let mut next = sample.clone();
            edit(
                &mut next.local.units[0],
                &mut next.enemies.as_mut().unwrap()[0],
            );
            state.publish(1, next);
        };
        let tank = || attack(5, 261, false);
        let yard = || attack(5, 262, true);
        change(|_, e| e.units[0].local_visibility = Some(Visibility::Unknown));
        assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
        change(|_, e| e.buildings[0].local_visibility = Some(Visibility::Hidden));
        assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
        change(|_, e| e.units[0].containment = Some("transported"));
        assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
        change(|_, e| e.units[0].target_kind = None);
        assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
        change(|_, e| e.units[0].observation_id = Some("27".into()));
        assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
        change(|_, e| e.buildings[0].object.health.as_mut().unwrap().current = 0.);
        assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
        change(|u, _| u.object.health = None);
        assert!(matches!(tank(), Err(Reason::UnitUnavailable)));
        change(|u, _| u.native_control = None);
        assert!(matches!(tank(), Err(Reason::CommandUnavailable)));
        change(|u, _| u.containment = Some("garrisoned"));
        assert!(matches!(tank(), Err(Reason::UnitContained)));
        change(|u, _| u.object.type_id = "0x139CBC97".into());
        assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
        let mut dog = sample;
        dog.local.units[0].object.type_id = "0xDDFC28DE".into();
        dog.local.units[0].object.position.x += 105.;
        state.publish(1, dog.clone());
        assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
        assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
        dog.enemies.as_mut().unwrap()[0].units[0].target_kind = Some(TargetUnitKind::Infantry);
        state.publish(1, dog);
        attack(5, 261, false).unwrap();
        state.invalidate_snapshot();
        assert!(matches!(
            attack(5, 261, false),
            Err(Reason::SnapshotUnavailable)
        ));
        state.begin_match(2, 2, None);
        assert!(matches!(attack(5, 261, false), Err(Reason::MatchChanged)));
    }

    #[cfg(windows)]
    #[test]
    fn native_ability_requires_the_selected_unit_to_still_offer_it() {
        use crate::commands::{Reason, validation::validate_unit};
        use ra3_agent_game::{AbilityTarget, UnitOrder};
        use unit_command::{AbilityTargetKind, NativeAbility, NativeCapabilities};

        let state = GameState::new(Source::Native);
        state.begin_match(1, 2, None);
        let id = state.match_id().unwrap();
        let mut sample = capture::demo_sample(5000);
        sample.local.units[0].native_id = Some(40);
        sample.local.units[0].native_control = Some(NativeCapabilities {
            direct_attack: None,
            stance: None,
            mode: None,
            abilities: vec![NativeAbility {
                id: "test-ability",
                label: "测试技能",
                target: AbilityTargetKind::None,
            }],
        });
        sample.local.units[1].native_id = Some(41);
        sample.local.units[1].containment = None;
        state.publish(1, sample);
        let mut action = UnitOrder::UseAbility {
            id: "test-ability".into(),
            target: AbilityTarget::None,
        };
        validate_unit(&state, id, 40, &mut action).unwrap();
        assert!(matches!(
            validate_unit(&state, id, 41, &mut action),
            Err(Reason::CommandRejected)
        ));
        let mut next = capture::demo_sample(5100);
        next.local.units[0].native_id = Some(40);
        state.publish(1, next);
        assert!(matches!(
            validate_unit(&state, id, 40, &mut action),
            Err(Reason::CommandRejected)
        ));
        state.begin_match(2, 2, None);
        assert!(matches!(
            validate_unit(&state, id, 40, &mut action),
            Err(Reason::MatchChanged)
        ));
    }

    #[test]
    fn destination_move_checks_the_demo_map() {
        let mut sample = capture::demo_sample(5000);
        let units = &mut sample.local.units;
        let mut control = super::units::DemoUnits::default();
        let order = |x| {
            let json = format!(r#"{{"type":"move","target":{{"x":{x},"y":2850}}}}"#);
            axum::Json::<Action>::from_bytes(json.as_bytes()).unwrap().0
        };
        let id = units[0].control.as_ref().unwrap().instance_id.clone();
        control.order(units, id.clone(), order(3350)).unwrap();
        assert_eq!(units[0].object.position.x, 3350.);
        assert!(control.order(units, id.clone(), order(2850)).is_err());
        assert!(
            axum::Json::<Action>::from_bytes(
                br#"{"type":"move","target":{"x":3350,"y":2850},"direction":"up"}"#,
            )
            .is_err()
        );
        assert!(control.order(units, id, order(9000)).is_err());
        assert_eq!(units[0].object.position.x, 3350.);
    }

    #[test]
    fn demo_attack_confirms_infantry_damage_and_keeps_it_after_sampling() {
        let state = Arc::new(GameState::new(Source::Demo));
        let demo = DemoBackend::new(Arc::clone(&state));
        state.begin_match(1, 2, None);
        let mut telemetry = capture::demo_sample(5000);
        let dog = telemetry
            .local
            .units
            .iter_mut()
            .find(|unit| unit.object.type_id == "AttackDog")
            .unwrap();
        let unit_id = dog.control.as_ref().unwrap().instance_id.clone();
        dog.object.position.x = 3750.0;
        dog.object.position.y = 2840.0;
        demo.publish(1, telemetry);
        let match_id = state.snapshot().ok().unwrap().match_id;
        let order = |target: &str| unit_command::Order {
            match_id,
            unit_id: unit_id.clone(),
            action: Action::Attack {
                player_id: 5,
                target_id: target.into(),
            },
        };
        assert!(matches!(
            demo.order_unit(order("enemy-tank-0")),
            Err(Error::UnitUnavailable)
        ));
        assert_eq!(
            demo.order_unit(order("enemy-infantry")).unwrap().sequence,
            2
        );
        demo.publish(1, capture::demo_sample(5100));
        let snapshot = state.snapshot().ok().unwrap();
        let injured = snapshot
            .telemetry
            .enemies
            .iter()
            .flatten()
            .flat_map(|enemy| &enemy.units)
            .find(|unit| unit.observation_id.as_deref() == Some("enemy-infantry"))
            .unwrap();
        assert_eq!(injured.object.health.as_ref().unwrap().current, 75.0);
    }

    #[test]
    fn concurrent_sampling_preserves_commands_and_new_matches_reset_simulation() {
        let state = Arc::new(GameState::new(Source::Demo));
        let demo = Arc::new(DemoBackend::new(Arc::clone(&state)));
        state.begin_match(1, 2, None);
        demo.publish(1, capture::demo_sample(5000));
        let snapshot = state.snapshot().ok().unwrap();
        let match_id = snapshot.match_id;
        let origin = snapshot.telemetry.local.units[0].object.position.x;
        let barrier = Arc::new(Barrier::new(3));
        let sampler = {
            let demo = Arc::clone(&demo);
            let barrier = Arc::clone(&barrier);
            thread::spawn(move || {
                barrier.wait();
                for _ in 0..20 {
                    demo.publish(1, capture::demo_sample(5000));
                }
            })
        };
        let controller = {
            let demo = Arc::clone(&demo);
            let barrier = Arc::clone(&barrier);
            thread::spawn(move || {
                barrier.wait();
                for _ in 0..20 {
                    demo.order_unit(unit_command::Order {
                        match_id,
                        unit_id: "starting-0".into(),
                        action: Action::Move(Movement::Step {
                            direction: Direction::Right,
                        }),
                    })
                    .unwrap();
                }
            })
        };
        barrier.wait();
        sampler.join().unwrap();
        controller.join().unwrap();
        let snapshot = state.snapshot().ok().unwrap();
        assert_eq!(snapshot.sequence, 41);
        assert_eq!(
            snapshot.telemetry.local.units[0].object.position.x,
            origin + 2000.0
        );
        demo.publish(1, capture::demo_sample(5000));
        assert_eq!(
            state.snapshot().ok().unwrap().telemetry.local.units[0]
                .object
                .position
                .x,
            origin + 2000.0
        );
        state.set_phase(GamePhase::Menu);
        state.begin_match(2, 2, None);
        demo.publish(1, capture::demo_sample(5000));
        assert!(state.snapshot().is_err());
        demo.publish(2, capture::demo_sample(5000));
        let next = state.snapshot().ok().unwrap();
        assert_eq!(next.sequence, 1);
        assert_ne!(next.match_id, match_id);
        assert_eq!(next.telemetry.local.units[0].object.position.x, origin);
        assert!(matches!(
            demo.order_unit(unit_command::Order {
                match_id,
                unit_id: "starting-0".into(),
                action: Action::Move(Movement::Step {
                    direction: Direction::Right
                }),
            }),
            Err(Error::MatchChanged)
        ));
    }
}
