pub(crate) mod capture;
mod production;
mod units;

use crate::{
    api::{
        hud,
        orders::{Error, Receipt},
        production as production_api, sound,
        telemetry::{PlayerTelemetry, ProtocolState, Telemetry},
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
            });
    }

    pub(crate) fn order_unit(&self, order: unit_command::Order) -> Result<Receipt, Error> {
        self.apply_order(order.match_id, |simulation, player| {
            simulation
                .units
                .order(&mut player.units, order.unit_id, order.action)
        })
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
        unit_command::{Action, Direction},
    };
    use std::{sync::Barrier, thread};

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
                        action: Action::Move {
                            direction: Direction::Right,
                        },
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
                action: Action::Move {
                    direction: Direction::Right
                },
            }),
            Err(Error::MatchChanged)
        ));
    }
}
