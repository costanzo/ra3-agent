use super::units as demo_units;
use std::collections::VecDeque;

use uuid::Uuid;

use crate::{
    api::production::{Action, QueueState, TrainCount, TrainingOption},
    api::telemetry::{Building, Health, ProductionItem, Telemetry, Unit, WorldObject},
    commands::Reason,
};

pub const BARRACKS_IDS: [&str; 2] = ["demo-barracks-west", "demo-barracks-east"];
const MAX_QUEUE: usize = 50;
const TICKS_TO_TRAIN: i32 = (10_000 / crate::runtime::CAPTURE_INTERVAL.as_millis()) as i32;
const OPTIONS: [TrainingOption; 3] = [
    TrainingOption {
        type_id: std::borrow::Cow::Borrowed("Peacekeeper"),
        name: "维和步兵",
        cost: 200,
        structure: None,
        requirements: None,
        disabled_reason: None,
    },
    TrainingOption {
        type_id: std::borrow::Cow::Borrowed("JavelinSoldier"),
        name: "标枪导弹兵",
        cost: 300,
        structure: None,
        requirements: None,
        disabled_reason: None,
    },
    TrainingOption {
        type_id: std::borrow::Cow::Borrowed("AttackDog"),
        name: "警犬",
        cost: 200,
        structure: None,
        requirements: None,
        disabled_reason: None,
    },
];

struct Job {
    id: Uuid,
    unit: TrainingOption,
    ticks: i32,
    paused: bool,
    waiting_for_funds: bool,
}

impl Job {
    fn new(unit: TrainingOption) -> Self {
        Self {
            id: Uuid::new_v4(),
            unit,
            ticks: 0,
            paused: false,
            waiting_for_funds: false,
        }
    }
}

pub struct DemoProduction {
    queues: [VecDeque<Job>; 2],
    rallies: [Option<crate::api::unit_command::MoveTarget>; 2],
    trained: Vec<(
        usize,
        TrainingOption,
        Option<crate::api::unit_command::MoveTarget>,
    )>,
    spent: i32,
}

impl Default for DemoProduction {
    fn default() -> Self {
        Self {
            queues: [
                OPTIONS.iter().take(2).cloned().map(Job::new).collect(),
                VecDeque::new(),
            ],
            rallies: [None; 2],
            trained: Vec::new(),
            spent: 0,
        }
    }
}

impl DemoProduction {
    pub fn tick(&mut self, sample: &mut Telemetry, advance: bool) {
        // The first snapshot shows the initial queue before any funds are spent.
        if advance {
            for (index, queue) in self.queues.iter_mut().enumerate() {
                let Some(job) = queue.front_mut().filter(|job| !job.paused) else {
                    continue;
                };
                let cost = job.unit.cost / TICKS_TO_TRAIN;
                let available = sample.local.player.credits.unwrap_or_default() - self.spent;
                job.waiting_for_funds = available < cost;
                if !job.waiting_for_funds {
                    self.spent += cost;
                    job.ticks += 1;
                    if job.ticks == TICKS_TO_TRAIN {
                        let job = queue.pop_front().expect("active production job");
                        self.trained.push((index, job.unit, self.rallies[index]));
                    }
                }
            }
        }
        sample.local.player.credits = sample
            .local
            .player
            .credits
            .map(|credits| credits - self.spent);
        for building in &mut sample.local.buildings {
            if let Some(index) = barracks_index(building) {
                self.write_queue(index, building);
            }
        }
        for (instance, (index, unit, rally)) in self.trained.iter().enumerate() {
            let Some(building) = sample
                .local
                .buildings
                .iter()
                .find(|building| building.instance_id.as_deref() == Some(BARRACKS_IDS[*index]))
            else {
                continue;
            };
            let mut position = building.object.position.clone();
            position.x += 45.0;
            if let Some(target) = rally {
                position.x = target.x.into();
                position.y = target.y.into();
            }
            let mut trained = Unit {
                object: WorldObject {
                    type_id: unit.type_id.to_string(),
                    veterancy: None,
                    shrunk: None,
                    no_attack: None,
                    name: unit.name.into(),
                    position,
                    health: Some(Health {
                        current: 150.0,
                        max: 150.0,
                    }),
                },
                weapon_mode: None,
                containment: None,
                unload_container_id: None,
                local_visibility: None,
                observation_id: None,
                faction: None,
                native_id: None,
                target_id: None,
                target_kind: None,
                native_control: None,
                control: None,
            };
            demo_units::configure(&mut trained, format!("trained-{instance}"));
            sample.local.units.push(trained);
        }
        sample.local.unit_count = sample.local.units.len() as u32;
    }

    pub fn order(&mut self, building: &mut Building, action: Action) -> Result<(), Reason> {
        let index = barracks_index(building).ok_or(Reason::BuildingUnavailable)?;
        let queue = &mut self.queues[index];
        match action {
            Action::Rally { target } => {
                let mut point = building.object.position.clone();
                point.x = target.x.into();
                point.y = target.y.into();
                if !demo_units::passable(&point) {
                    return Err(Reason::InvalidPoint);
                }
                self.rallies[index] = Some(target);
            }
            Action::Train { type_id, count } => {
                if building.trainable.iter().flatten().any(|option| {
                    option.type_id == type_id.as_str() && option.disabled_reason.is_some()
                }) {
                    return Err(Reason::TechLocked);
                }
                let unit = OPTIONS
                    .iter()
                    .find(|unit| unit.type_id == type_id.as_str())
                    .ok_or(Reason::CommandRejected)?;
                let requested = match count {
                    TrainCount::One => 1,
                    TrainCount::Five => 5,
                };
                let count = requested.min(MAX_QUEUE - queue.len());
                if count == 0 {
                    return Err(Reason::QueueFull);
                }
                queue.extend((0..count).map(|_| Job::new(unit.clone())));
            }
            Action::UpgradeClearance {}
            | Action::Build { .. }
            | Action::Place { .. }
            | Action::Sell {}
            | Action::Repair { .. } => {
                return Err(Reason::UnsupportedSource);
            }
            Action::Pause { item_id } => {
                let job = queue
                    .front_mut()
                    .filter(|job| job.id == item_id && !job.paused)
                    .ok_or(Reason::QueueChanged)?;
                job.paused = true;
            }
            Action::Resume { item_id } => {
                let job = queue
                    .front_mut()
                    .filter(|job| job.id == item_id && job.paused)
                    .ok_or(Reason::QueueChanged)?;
                job.paused = false;
            }
            Action::Cancel { item_id } => {
                if queue.front().is_none_or(|job| job.id != item_id) {
                    return Err(Reason::QueueChanged);
                }
                queue.pop_front();
            }
        }
        self.write_queue(index, building);
        Ok(())
    }

    fn write_queue(&self, index: usize, building: &mut Building) {
        let mut options = OPTIONS.to_vec();
        options.push(TrainingOption {
            type_id: "0x53E0EB12".into(),
            name: "谭雅",
            cost: 2000,
            structure: None,
            requirements: None,
            disabled_reason: Some("需要三级盟军许可".into()),
        });
        building.trainable = Some(options);
        building.production = Some(
            self.queues[index]
                .iter()
                .enumerate()
                .map(|(position, job)| {
                    let state = if position > 0 {
                        QueueState::Queued
                    } else if job.paused {
                        QueueState::Paused
                    } else if job.waiting_for_funds {
                        QueueState::WaitingForFunds
                    } else {
                        QueueState::Producing
                    };
                    ProductionItem {
                        id: Some(job.id),
                        type_id: job.unit.type_id.to_string(),
                        name: Some(job.unit.name),
                        progress: Some(job.ticks as f32 * 100.0 / TICKS_TO_TRAIN as f32),
                        state: Some(state),
                    }
                })
                .collect(),
        );
    }
}

fn barracks_index(building: &Building) -> Option<usize> {
    BARRACKS_IDS
        .iter()
        .position(|id| building.instance_id.as_deref() == Some(*id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::telemetry::Position;

    #[test]
    fn new_rally_only_affects_future_exits() {
        let mut demo = DemoProduction::default();
        for x in [3350., 3500.] {
            let mut sample = super::super::capture::demo_sample(5000);
            let barracks = sample
                .local
                .buildings
                .iter_mut()
                .find(|b| b.instance_id.as_deref() == Some(BARRACKS_IDS[0]))
                .unwrap();
            demo.order(
                barracks,
                Action::Rally {
                    target: crate::api::unit_command::MoveTarget { x, y: 2850. },
                },
            )
            .unwrap();
            demo.queues[0].front_mut().unwrap().ticks = TICKS_TO_TRAIN - 1;
            demo.tick(&mut sample, true);
            assert_eq!(
                sample.local.units.last().unwrap().object.position.x,
                f64::from(x)
            );
            assert_eq!(
                sample
                    .local
                    .units
                    .iter()
                    .find(|u| u.observation_id.as_deref() == Some("trained-0"))
                    .unwrap()
                    .object
                    .position
                    .x,
                3350.
            );
        }
    }

    #[test]
    fn trains_five_with_distinct_queue_items_and_respects_capacity() {
        let mut demo = DemoProduction::default();
        let mut barracks = Building {
            weapon_mode: None,
            local_visibility: None,
            instance_id: Some(BARRACKS_IDS[1].into()),
            object: WorldObject {
                type_id: "AlliedBarracks".into(),
                veterancy: None,
                shrunk: None,
                no_attack: None,
                name: "新兵训练营".into(),
                position: Position {
                    x: 0.0,
                    y: 0.0,
                    z: 0.0,
                },
                health: None,
            },
            production: Some(Vec::new()),
            trainable: None,
            native_control: None,
        };
        let batch = || Action::Train {
            count: TrainCount::Five,
            type_id: OPTIONS[0].type_id.to_string(),
        };
        demo.order(&mut barracks, batch()).unwrap();
        let queue = barracks.production.as_ref().unwrap();
        assert_eq!(queue.len(), 5);
        let ids: std::collections::HashSet<_> = queue.iter().map(|item| item.id.unwrap()).collect();
        assert_eq!(ids.len(), 5);

        demo.order(
            &mut barracks,
            Action::Train {
                count: TrainCount::One,
                type_id: OPTIONS[0].type_id.to_string(),
            },
        )
        .unwrap();
        assert_eq!(barracks.production.as_ref().unwrap().len(), 6);
        for _ in 0..9 {
            demo.order(&mut barracks, batch()).unwrap();
        }
        assert_eq!(barracks.production.as_ref().unwrap().len(), MAX_QUEUE);
        assert!(matches!(
            demo.order(&mut barracks, batch()),
            Err(Reason::QueueFull)
        ));
    }
}
