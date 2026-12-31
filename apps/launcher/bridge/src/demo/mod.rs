pub(crate) mod capture;
mod production;
mod units;

use crate::{
    api::{
        orders::Order,
        player, sound,
        telemetry::{PlayerTelemetry, ProtocolState, TargetUnitKind, Telemetry, Visibility},
        unit_command,
    },
    commands::Reason,
    state::{GameState, control::Control},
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
    routes: HashMap<String, DemoRoute>,
    protocol_cooldowns: HashMap<u32, Instant>,
    evacuated: HashSet<String>,
    enemy_health: HashMap<(u32, String), f32>,
}

struct DemoRoute {
    steps: Vec<unit_command::RouteStep>,
    next: usize,
    repeat: bool,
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
                if advance {
                    simulation.advance_routes(telemetry);
                }
            });
    }

    pub(crate) fn apply(&self, control: Control, order: Order) -> Result<u64, Reason> {
        // Keep the same lock order as publish().
        let mut simulation = self.simulation.lock().expect("demo simulation");
        self.state
            .update_telemetry(control, |telemetry| match order {
                Order::Unit(order) => simulation.unit_order(telemetry, order),
                Order::Building(order) => {
                    let building = telemetry
                        .local
                        .buildings
                        .iter_mut()
                        .find(|building| {
                            building.instance_id.as_deref() == Some(&order.building_id)
                        })
                        .ok_or(Reason::BuildingUnavailable)?;
                    simulation.production.order(building, order.action)
                }
                Order::Player(order) => {
                    let player::Action::ActivateProtocol { protocol_id } = order.action else {
                        return Err(Reason::UnsupportedSource);
                    };
                    let id = protocol_id.get();
                    let active =
                        telemetry
                            .local
                            .player
                            .protocols
                            .iter()
                            .flatten()
                            .any(|protocol| {
                                protocol.id == id && protocol.state == ProtocolState::Active
                            });
                    if !active {
                        return Err(Reason::ProtocolUnavailable);
                    }
                    simulation
                        .protocol_cooldowns
                        .insert(id, Instant::now() + Duration::from_secs(12));
                    simulation.apply_hud_state(&mut telemetry.local);
                    Ok(())
                }
            })
    }

    pub(crate) fn set_sound(&self, settings: sound::Settings) -> Result<sound::Status, Reason> {
        let _simulation = self.simulation.lock().expect("demo simulation");
        let sound::Status::Ready { session_id, .. } = self.state.sound() else {
            return Err(Reason::SoundUnavailable);
        };
        if session_id != settings.session_id {
            return Err(Reason::SessionChanged);
        }
        let status = sound::Status::demo(session_id, settings.background_enabled);
        self.state.set_sound(status);
        self.state.notify();
        Ok(status)
    }
}

impl Simulation {
    fn unit_order(
        &mut self,
        telemetry: &mut Telemetry,
        order: unit_command::Order,
    ) -> Result<(), Reason> {
        use unit_command::Action;
        let unit_id = order.unit_id;
        if let Action::Route { mode, steps } = order.action {
            return self.start_route(telemetry, unit_id, mode, steps);
        }
        if let Action::Group { members, order } = order.action {
            return self.group_order(telemetry, &unit_id, &members, order);
        }
        let others = match &order.action {
            Action::Formation { members, .. } => members.clone(),
            _ => vec![],
        };
        let clear = !matches!(
            &order.action,
            Action::SetStance { .. } | Action::SetMode { .. }
        );
        self.execute_step(telemetry, &unit_id, order.action)?;
        if clear {
            self.routes.remove(&unit_id);
            for id in others {
                self.routes.remove(&id);
            }
        }
        Ok(())
    }

    fn group_order(
        &mut self,
        telemetry: &mut Telemetry,
        leader: &str,
        members: &[String],
        order: unit_command::GroupOrder,
    ) -> Result<(), Reason> {
        use unit_command::{AttackTarget, GroupOrder};
        if !unit_command::valid_members(leader, members) {
            return Err(Reason::InvalidRequest);
        }
        let actors = std::iter::once(leader).chain(members.iter().map(String::as_str));
        match order {
            GroupOrder::Attack {
                player_id,
                target_id,
                target_type: AttackTarget::Unit,
            } => {
                self.attack(telemetry, actors.clone(), player_id, &target_id)?;
            }
            GroupOrder::Attack { .. } => return Err(Reason::UnsupportedSource),
            _ => {
                // Stage all changes, including scatter offsets. A late rejection must
                // leave both the current sample and the next published state intact.
                let mut staged = self.units.clone();
                let mut sample = telemetry.local.units.clone();
                for id in actors.clone() {
                    staged.order(&mut sample, id.to_owned(), order.clone().action())?;
                }
                self.units = staged;
                telemetry.local.units = sample;
                if matches!(order, GroupOrder::SetStance { .. }) {
                    return Ok(());
                }
            }
        }
        for id in actors {
            self.routes.remove(id);
        }
        Ok(())
    }

    fn start_route(
        &mut self,
        telemetry: &mut Telemetry,
        leader: String,
        mode: unit_command::RouteMode,
        mut steps: Vec<unit_command::RouteStep>,
    ) -> Result<(), Reason> {
        use unit_command::{MoveTarget, RouteMode, RouteStep};
        if !unit_command::valid_route(&leader, mode, &steps) {
            return Err(Reason::InvalidRequest);
        }
        let repeat = mode == RouteMode::Patrol;
        if repeat {
            let start = &telemetry
                .local
                .units
                .iter()
                .find(|u| u.control.as_ref().is_some_and(|c| c.instance_id == leader))
                .ok_or(Reason::UnitUnavailable)?
                .object
                .position;
            steps.push(RouteStep::Move {
                unit_id: leader,
                mode: None,
                target: MoveTarget {
                    x: start.x as f32,
                    y: start.y as f32,
                },
            });
        }
        // Dry-run the entire plan against disposable state. A bad last point
        // must never move the first actor or replace an existing route.
        let mut preview = Simulation {
            units: self.units.clone(),
            ..Default::default()
        };
        let mut sample = telemetry.clone();
        for step in &steps {
            preview.execute_step(&mut sample, step.id(), step.clone().action())?;
        }
        let mut routes = HashMap::new();
        for step in steps {
            routes
                .entry(step.id().to_owned())
                .or_insert_with(|| DemoRoute {
                    steps: Vec::new(),
                    next: 0,
                    repeat,
                })
                .steps
                .push(step);
        }
        for (id, route) in routes {
            self.routes.remove(&id);
            self.advance_route(telemetry, id, route);
        }
        Ok(())
    }

    fn advance_routes(&mut self, telemetry: &mut Telemetry) {
        for (id, route) in std::mem::take(&mut self.routes) {
            self.advance_route(telemetry, id, route);
        }
    }

    fn advance_route(&mut self, telemetry: &mut Telemetry, id: String, mut route: DemoRoute) {
        let step = route.steps[route.next].clone();
        if self.execute_step(telemetry, &id, step.action()).is_err() {
            return;
        }
        route.next = (route.next + 1) % route.steps.len();
        if route.repeat || route.next != 0 {
            self.routes.insert(id, route);
        }
    }

    fn execute_step(
        &mut self,
        telemetry: &mut Telemetry,
        unit_id: &str,
        action: unit_command::Action,
    ) -> Result<(), Reason> {
        use unit_command::{Action, AttackTarget};
        match action {
            Action::Attack {
                player_id,
                target_id,
                target_type: AttackTarget::Unit,
            } => self.attack(telemetry, std::iter::once(unit_id), player_id, &target_id),
            Action::Attack { .. } | Action::UseAbility { .. } => Err(Reason::UnsupportedSource),
            Action::Unload {} => {
                let contained = telemetry.local.units.iter().any(|unit| {
                    unit.containment.is_some()
                        && unit
                            .control
                            .as_ref()
                            .is_some_and(|control| control.instance_id == unit_id)
                });
                if !contained {
                    return Err(Reason::NotContained);
                }
                self.evacuated.insert(unit_id.to_owned());
                self.apply_hud_state(&mut telemetry.local);
                Ok(())
            }
            action => self
                .units
                .order(&mut telemetry.local.units, unit_id.to_owned(), action),
        }
    }

    fn attack<'a>(
        &mut self,
        telemetry: &mut Telemetry,
        actors: impl Iterator<Item = &'a str>,
        player_id: u32,
        target_id: &str,
    ) -> Result<(), Reason> {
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
            .ok_or(Reason::TargetUnavailable)?;
        // All attackers see the same initial target, even if the first shot is lethal.
        let mut damage = 0.;
        for id in actors {
            let attacker = telemetry
                .local
                .units
                .iter()
                .find(|u| {
                    u.control.as_ref().is_some_and(|c| c.instance_id == id)
                        && u.object.health.as_ref().is_some_and(|h| h.current > 0.)
                })
                .ok_or(Reason::UnitUnavailable)?;
            if attacker.containment.is_some() {
                return Err(Reason::UnitContained);
            }
            if attacker.object.no_attack == Some(true) {
                return Err(Reason::CommandUnavailable);
            }
            let (range, shot) = match attacker.object.type_id.as_str() {
                "Peacekeeper" => (160.0, 24.0),
                "JavelinSoldier" => (225.0, 56.0),
                "AttackDog" if target.target_kind == Some(TargetUnitKind::Infantry) => (90.0, 75.0),
                "AttackDog" => return Err(Reason::TargetUnavailable),
                _ => return Err(Reason::CommandUnavailable),
            };
            let a = &attacker.object.position;
            let b = &target.object.position;
            if !(0.0..=range).contains(&(a.x - b.x).hypot(a.y - b.y)) {
                return Err(Reason::TargetUnavailable);
            }
            damage += shot;
        }
        let health = target
            .object
            .health
            .as_mut()
            .filter(|health| health.current > 0.0)
            .ok_or(Reason::TargetUnavailable)?;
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
        unit_command::{Action, AttackTarget, Direction, Movement},
    };
    use std::{sync::Barrier, thread};

    #[test]
    fn patrol_loops_until_stop_and_a_bad_plan_cannot_cancel_it() {
        use unit_command::{MoveTarget, RouteMode, RouteStep};
        let mut sample = capture::demo_sample(5000);
        let mut sim = Simulation::default();
        let id = "starting-0".to_owned();
        let point = |unit_id: &str, x| RouteStep::Move {
            unit_id: unit_id.into(),
            target: MoveTarget { x, y: 2850. },
            mode: None,
        };
        let x = |s: &Telemetry| s.local.units[0].object.position.x;
        let origin = x(&sample);
        sim.start_route(
            &mut sample,
            id.clone(),
            RouteMode::Patrol,
            vec![point(&id, 3350.)],
        )
        .unwrap();
        assert_eq!(x(&sample), 3350.);
        assert!(
            sim.start_route(
                &mut sample,
                id.clone(),
                RouteMode::Plan,
                vec![point(&id, 3500.), point("starting-2", 2850.)]
            )
            .is_err()
        );
        assert_eq!(x(&sample), 3350.);
        sim.advance_routes(&mut sample);
        assert!((x(&sample) - origin).abs() < 0.01);
        sim.advance_routes(&mut sample);
        assert_eq!(x(&sample), 3350.);
        sim.unit_order(
            &mut sample,
            unit_command::Order {
                match_id: Uuid::nil(),
                unit_id: id.clone(),
                action: Action::Stop {},
            },
        )
        .unwrap();
        sim.advance_routes(&mut sample);
        assert_eq!(x(&sample), 3350.);
        assert!(sim.routes.is_empty());
        sim.start_route(
            &mut sample,
            id.clone(),
            RouteMode::Plan,
            vec![
                point(&id, 3500.),
                point("starting-2", 3550.),
                point(&id, 3600.),
            ],
        )
        .unwrap();
        assert_eq!(x(&sample), 3500.);
        assert_eq!(sample.local.units[2].object.position.x, 3550.);
        sim.advance_routes(&mut sample);
        assert_eq!(x(&sample), 3600.);
        assert!(sim.routes.is_empty());
    }

    #[test]
    fn group_stance_keeps_patrol_and_only_successful_movement_orders_interrupt_it() {
        use unit_command::{GroupOrder, MoveTarget, RouteMode, RouteStep, Stance};
        let mut sample = capture::demo_sample(5000);
        let mut sim = Simulation::default();
        for id in ["starting-0", "starting-2", "starting-6"] {
            sim.start_route(
                &mut sample,
                id.to_owned(),
                RouteMode::Patrol,
                vec![RouteStep::Move {
                    unit_id: id.into(),
                    target: MoveTarget { x: 3350., y: 2850. },
                    mode: None,
                }],
            )
            .unwrap();
        }
        let group = |member: &str, order| unit_command::Order {
            match_id: Uuid::nil(),
            unit_id: "starting-0".into(),
            action: Action::Group {
                members: vec![member.into()],
                order,
            },
        };
        sim.unit_order(
            &mut sample,
            group(
                "starting-2",
                GroupOrder::SetStance {
                    stance: Stance::HoldFire,
                },
            ),
        )
        .unwrap();
        assert_eq!(sim.routes.len(), 3);
        for i in [0, 2] {
            assert!(matches!(
                sample.local.units[i].control.as_ref().unwrap().stance,
                Stance::HoldFire
            ));
        }
        assert_eq!(
            sim.unit_order(&mut sample, group("starting-1", GroupOrder::Stop {})),
            Err(Reason::UnitContained)
        );
        assert_eq!(sim.routes.len(), 3);
        sim.unit_order(&mut sample, group("starting-2", GroupOrder::Stop {}))
            .unwrap();
        assert_eq!(sim.routes.len(), 1);
        sim.advance_routes(&mut sample);
        assert_ne!(sample.local.units[6].object.position.x, 3350.);
        sim.unit_order(&mut sample, group("starting-2", GroupOrder::Scatter {}))
            .unwrap();
        for i in [0, 2] {
            let pos = &sample.local.units[i].object.position;
            assert!(((pos.x - 3350.).hypot(pos.y - 2850.) - 100.).abs() < 0.001);
        }
    }

    #[test]
    fn formation_checks_every_member_and_slot_before_moving() {
        let mut sample = capture::demo_sample(5000);
        let units = &mut sample.local.units;
        let mut control = DemoUnits::default();
        let order = |id: &str| Action::Formation {
            members: vec![id.into()],
            target: unit_command::MoveTarget { x: 3350., y: 2850. },
            columns: 2,
            angle: 0.,
        };
        let origin = units[0].object.position.y;
        assert!(
            control
                .order(units, "starting-0".into(), order("starting-1"))
                .is_err()
        );
        assert_eq!(units[0].object.position.y, origin);
        control
            .order(units, "starting-0".into(), order("starting-2"))
            .unwrap();
        assert_eq!(units[0].object.position.y, 2820.);
        assert_eq!(units[2].object.position.y, 2880.);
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
        let aircraft = units[5].control.as_ref().unwrap().instance_id.clone();
        control.order(units, aircraft.clone(), order(2850)).unwrap();
        assert!(control.order(units, aircraft, order(9000)).is_err());
    }

    #[test]
    fn ground_destinations_and_rallies_follow_the_published_shoreline() {
        use crate::api::{production::Action::Rally, unit_command::MoveTarget};

        let state = GameState::new(Source::Demo);
        state.begin_match(1, 2, None);
        let map = state.match_map().unwrap().terrain;
        assert_eq!(map.columns, map.width.div_ceil(map.step) + 1);
        assert_eq!(map.rows, map.height.div_ceil(map.step) + 1);
        assert_eq!(map.elevations.len(), (map.columns * map.rows) as usize);
        let mut sample = capture::demo_sample(5000);
        let mut sim = Simulation::default();
        let barracks = &mut sample.local.buildings[1];
        for (x, y, land) in [
            (2100., 2850., false),
            (2250., 1750., false),
            (2200., 2850., false),
            (2201., 2850., true),
            (2799., 2850., true),
            (2800., 2850., false),
            (2850., 2850., false),
            (2901., 2850., true),
            (2850., 3001., true),
            (3350., 2850., true),
        ] {
            assert_eq!(
                map.elevation_at(x, y).unwrap() > map.water_height.unwrap(),
                land
            );
            let target = MoveTarget { x, y };
            assert_eq!(
                sim.production.order(barracks, Rally { target }).is_ok(),
                land
            );
            let action = Action::Move(Movement::Destination { target });
            assert_eq!(
                sim.units
                    .order(&mut sample.local.units, "starting-0".into(), action)
                    .is_ok(),
                land
            );
        }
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
        let control = state
            .change_control(crate::state::control::Change::Acquire { match_id })
            .unwrap()
            .unwrap();
        let order = |target: &str| {
            Order::Unit(unit_command::Order {
                match_id,
                unit_id: unit_id.clone(),
                action: Action::Attack {
                    player_id: 5,
                    target_id: target.into(),
                    target_type: AttackTarget::Unit,
                },
            })
        };
        assert!(matches!(
            demo.apply(control, order("enemy-tank-0")),
            Err(Reason::TargetUnavailable)
        ));
        assert_eq!(demo.apply(control, order("enemy-infantry")).unwrap(), 2);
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
        let control = state
            .change_control(crate::state::control::Change::Acquire { match_id })
            .unwrap()
            .unwrap();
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
                    demo.apply(
                        control,
                        Order::Unit(unit_command::Order {
                            match_id,
                            unit_id: "starting-0".into(),
                            action: Action::Move(Movement::Step {
                                direction: Direction::Right,
                            }),
                        }),
                    )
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
            demo.apply(
                control,
                Order::Unit(unit_command::Order {
                    match_id,
                    unit_id: "starting-0".into(),
                    action: Action::Move(Movement::Step {
                        direction: Direction::Right
                    }),
                })
            ),
            Err(Reason::MatchChanged)
        ));
    }
}
