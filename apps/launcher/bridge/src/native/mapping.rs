use crate::api::{
    production::{QueueState, TrainingOption},
    telemetry::{
        Building, BuildingControl, Faction, Health, Player, PlayerTelemetry, Position, Power,
        ProductionItem, Protocol, ProtocolState, TargetUnitKind, Unit, UnitIdentity, Visibility,
        WorldObject,
    },
    unit_command::{AbilityTargetKind, NativeAbility, NativeCapabilities, NativeMode, Stance},
};
use ra3_agent_game::UnitSnapshot;
use std::collections::HashSet;

impl From<ra3_agent_game::Faction> for Faction {
    fn from(faction: ra3_agent_game::Faction) -> Self {
        match faction {
            ra3_agent_game::Faction::Allies => Self::Allies,
            ra3_agent_game::Faction::Soviet => Self::Soviet,
            ra3_agent_game::Faction::Japan => Self::Japan,
        }
    }
}

impl From<ra3_agent_game::Visibility> for Visibility {
    fn from(visibility: ra3_agent_game::Visibility) -> Self {
        match visibility {
            ra3_agent_game::Visibility::Visible => Self::Visible,
            ra3_agent_game::Visibility::Hidden => Self::Hidden,
        }
    }
}

impl From<ra3_agent_game::Protocol> for Protocol {
    fn from(protocol: ra3_agent_game::Protocol) -> Self {
        use ra3_agent_game::ProtocolState as GameState;
        Self {
            id: protocol.id,
            name: protocol.name,
            state: match protocol.state {
                GameState::Active => ProtocolState::Active,
                GameState::Passive => ProtocolState::Passive,
                GameState::Superseded => ProtocolState::Superseded,
            },
            cooldown_seconds: None,
        }
    }
}

impl From<ra3_agent_game::Power> for Power {
    fn from(power: ra3_agent_game::Power) -> Self {
        Self {
            generated: power.generated,
            consumed: power.consumed,
        }
    }
}

pub(super) fn rgb_hex(color: Option<u32>) -> Option<String> {
    color.map(|rgb| format!("#{rgb:06X}"))
}

pub(super) fn player_telemetry(
    player: Player,
    sample: UnitSnapshot,
    local: bool,
) -> PlayerTelemetry {
    let unloadable: HashSet<_> = sample
        .units
        .iter()
        .filter(|unit| unit.can_unload)
        .map(|unit| unit.object_id)
        .chain(
            sample
                .structures
                .buildings
                .iter()
                .filter(|building| {
                    building
                        .control
                        .as_ref()
                        .is_some_and(|control| control.can_unload)
                })
                .map(|building| building.object_id),
        )
        .collect();
    let units = sample
        .units
        .into_iter()
        .map(|unit| {
            let container = unit
                .container_id
                .filter(|id| local && unloadable.contains(id));
            let mut result = unit_telemetry(unit, local, None);
            result.unload_container_id = container;
            result
        })
        .collect();
    PlayerTelemetry {
        player,
        unit_count: sample.unit_count,
        units,
        unit_roster: Some(
            sample
                .unit_roster
                .into_iter()
                .map(|entry| UnitIdentity {
                    observation_id: entry.object_id.to_string(),
                    type_id: format!("0x{:08X}", entry.template_hash),
                    name: entry.name,
                    faction: entry.faction.into(),
                })
                .collect(),
        ),
        building_count: sample.structures.count,
        buildings: sample
            .structures
            .buildings
            .into_iter()
            .map(building)
            .collect(),
    }
}

pub(super) fn unit_telemetry(
    unit: ra3_agent_game::Unit,
    local: bool,
    local_visibility: Option<Visibility>,
) -> Unit {
    let valid_id = unit.object_id != 0 && unit.object_id != u32::MAX;
    let target_kind = if valid_id && !matches!(local_visibility, Some(Visibility::Hidden)) {
        unit.target_kind.map(|kind| match kind {
            ra3_agent_game::TargetUnitKind::Infantry => TargetUnitKind::Infantry,
            ra3_agent_game::TargetUnitKind::Vehicle => TargetUnitKind::Vehicle,
        })
    } else {
        None
    };
    Unit {
        object: world_object(unit.object),
        weapon_mode: unit.weapon_mode,
        containment: unit.containment.map(|state| match state {
            ra3_agent_game::Containment::Transported => "transported",
            ra3_agent_game::Containment::Garrisoned => "garrisoned",
        }),
        unload_container_id: None,
        local_visibility,
        observation_id: (valid_id && matches!(local_visibility, None | Some(Visibility::Visible)))
            .then(|| unit.object_id.to_string()),
        faction: Some(unit.faction.into()),
        native_id: (local && valid_id).then_some(unit.object_id),
        target_id: target_kind.map(|_| unit.object_id),
        target_kind,
        native_control: unit.native_control.map(Into::into),
        control: None,
    }
}

fn world_object(object: ra3_agent_game::WorldObject) -> WorldObject {
    let [x, y, z] = object.position.map(f64::from);
    WorldObject {
        type_id: format!("0x{:08X}", object.template_hash),
        name: object.name.into(),
        position: Position { x, y, z },
        health: object.health.map(|health| Health {
            current: health.current,
            max: health.max,
        }),
    }
}

pub(super) fn building(building: ra3_agent_game::Building) -> Building {
    let unavailable: std::collections::HashMap<_, _> =
        building.unavailable_options.into_iter().rev().collect();
    let trainable = (!building.options.is_empty()).then(|| {
        building
            .options
            .iter()
            .filter_map(|option| {
                Some(TrainingOption {
                    type_id: format!("0x{:08X}", option.template_hash).into(),
                    name: option.name()?,
                    cost: option.base_cost,
                    structure: option.structure.then_some(true),
                    disabled_reason: unavailable.get(&option.template_hash).cloned(),
                })
            })
            .collect()
    });
    Building {
        object: world_object(building.object),
        local_visibility: building.local_visibility.map(Into::into),
        instance_id: (building.object_id != 0 && building.object_id != u32::MAX)
            .then(|| building.object_id.to_string()),
        trainable,
        native_control: building.control.map(|control| BuildingControl {
            can_sell: control.can_sell,
            repairing: control.repairing,
        }),
        production: building.production.map(|queue| {
            queue
                .into_iter()
                .map(|item| ProductionItem {
                    id: None,
                    type_id: format!("0x{:08X}", item.template_hash),
                    name: item.name,
                    progress: item.progress,
                    state: Some(if !item.active {
                        QueueState::Queued
                    } else if item.paused {
                        QueueState::Paused
                    } else if item.ready_to_place {
                        QueueState::ReadyToPlace
                    } else {
                        QueueState::Producing
                    }),
                })
                .collect()
        }),
    }
}
#[cfg(windows)]
impl From<ra3_agent_game::NativeCapabilities> for NativeCapabilities {
    fn from(control: ra3_agent_game::NativeCapabilities) -> Self {
        use ra3_agent_game::Stance as GameStance;
        Self {
            stance: control.stance.map(|stance| match stance {
                GameStance::Aggressive => Stance::Aggressive,
                GameStance::Guard => Stance::Guard,
                GameStance::HoldGround => Stance::HoldGround,
                GameStance::HoldFire => Stance::HoldFire,
            }),
            mode: control.mode.map(|mode| NativeMode {
                alternate: mode.alternate,
                next_label: mode.next_label,
            }),
            abilities: control
                .abilities
                .iter()
                .map(|ability| NativeAbility {
                    id: ability.id,
                    label: ability.label,
                    target: match ability.target {
                        ra3_agent_game::TargetKind::None => AbilityTargetKind::None,
                        ra3_agent_game::TargetKind::Position => AbilityTargetKind::Position,
                        ra3_agent_game::TargetKind::EnemyVehicle => AbilityTargetKind::EnemyVehicle,
                        ra3_agent_game::TargetKind::Infantry => AbilityTargetKind::Infantry,
                    },
                })
                .collect(),
        }
    }
}
