use crate::api::{
    production::{ProductionRequirements, QueueState, TrainingOption},
    telemetry::{
        Building, BuildingControl, Faction, Health, Player, PlayerTelemetry, Position, Power,
        ProductionItem, Protocol, ProtocolState, TargetUnitKind, Unit, UnitIdentity, UnitPose,
        Visibility, WorldObject,
    },
    unit_command::{NativeAbility, NativeCapabilities, NativeMode, Stance},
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
            .map(|item| building(item, false))
            .collect(),
    }
}

pub(super) fn enemy_unit_telemetry(unit: ra3_agent_game::Unit) -> Unit {
    let visibility = unit
        .local_visibility
        .map(Visibility::from)
        .unwrap_or(Visibility::Unknown);
    unit_telemetry(unit, false, Some(visibility))
}

fn unit_telemetry(
    unit: ra3_agent_game::Unit,
    local: bool,
    local_visibility: Option<Visibility>,
) -> Unit {
    let valid_id = unit.object_id != 0 && unit.object_id != u32::MAX;
    // Friendly units omit visibility. Enemy units need a confirmed sighting.
    let observed = valid_id && matches!(local_visibility, None | Some(Visibility::Visible));
    let target_kind = if observed {
        unit.target_kind.map(|kind| match kind {
            ra3_agent_game::TargetUnitKind::Infantry => TargetUnitKind::Infantry,
            ra3_agent_game::TargetUnitKind::Vehicle => TargetUnitKind::Vehicle,
            ra3_agent_game::TargetUnitKind::Aircraft => TargetUnitKind::Aircraft,
        })
    } else {
        None
    };
    let native_control = unit.native_control.map(|mut control| {
        let available = local
            && valid_id
            && unit.containment.is_none()
            && unit
                .object
                .health
                .is_some_and(|h| h.current.is_finite() && h.current > 0.);
        control.direct_attack &= available && unit.object.no_attack != Some(true);
        let mut mapped = NativeCapabilities::from(control);
        if !available {
            mapped.abilities.retain(|ability| ability.id != "deploy");
        }
        mapped
    });
    let publish_weapon = local_visibility.is_none() || (observed && unit.containment.is_none());
    Unit {
        object: world_object(unit.object, publish_weapon),
        pose: unit
            .pose
            .filter(|_| observed && unit.containment.is_none())
            .map(|pose| UnitPose {
                facing: pose.facing,
                over_water: pose.over_water,
                submerged: pose.submerged,
                airborne: pose.airborne,
            }),
        weapon_mode: unit.weapon_mode.filter(|_| publish_weapon),
        containment: unit.containment.map(|state| match state {
            ra3_agent_game::Containment::Transported => "transported",
            ra3_agent_game::Containment::Garrisoned => "garrisoned",
        }),
        unload_container_id: None,
        local_visibility,
        observation_id: observed.then(|| unit.object_id.to_string()),
        faction: Some(unit.faction.into()),
        native_id: (local && valid_id).then_some(unit.object_id),
        target_id: target_kind.map(|_| unit.object_id),
        target_kind,
        native_control,
        control: None,
    }
}

fn world_object(object: ra3_agent_game::WorldObject, publish_weapon: bool) -> WorldObject {
    let [x, y, z] = object.position.map(f64::from);
    WorldObject {
        type_id: format!("0x{:08X}", object.template_hash),
        name: object.name.into(),
        position: Position { x, y, z },
        veterancy: object.veterancy.filter(|_| publish_weapon),
        shrunk: object.shrunk.filter(|_| publish_weapon),
        no_attack: object.no_attack.filter(|_| publish_weapon),
        health: object.health.map(|health| Health {
            current: health.current,
            max: health.max,
        }),
    }
}

fn training_option(offer: &ra3_agent_game::ProductionOffer) -> Option<TrainingOption> {
    use ra3_agent_game::UpgradeRequirement;
    let option = offer.option;
    Some(TrainingOption {
        type_id: format!("0x{:08X}", option.template_hash).into(),
        name: option.name()?,
        cost: option.base_cost,
        structure: option.structure.then_some(true),
        disabled_reason: offer.disabled_reason(),
        requirements: Some(ProductionRequirements {
            producer_ready: offer.producer_ready,
            missing_structures: offer
                .missing_structures
                .iter()
                .map(|id| format!("0x{id:08X}"))
                .collect(),
            upgrade: match offer.upgrade {
                UpgradeRequirement::Met => "met",
                UpgradeRequirement::Missing(_) => "missing",
                UpgradeRequirement::Unknown => "unknown",
                UpgradeRequirement::NotRequired => "not_required",
            },
        }),
    })
}

#[cfg(test)]
#[test]
fn production_requirements_preserve_all_blockers_and_legacy_reason() {
    use ra3_agent_game::{ProductionOffer, ProductionOption, UpgradeRequirement};
    let mut offer = ProductionOffer {
        option: ProductionOption {
            template_hash: 0x53E0EB12,
            base_cost: 2000,
            structure: false,
        },
        producer_ready: Some(true),
        missing_structures: vec![0xCA9257EB],
        upgrade: UpgradeRequirement::Missing("需要三级盟军许可"),
    };

    let value = training_option(&offer).unwrap();
    assert_eq!(value.disabled_reason.as_deref(), Some("需要三级盟军许可"));
    let requirements = value.requirements.unwrap();
    assert_eq!(requirements.producer_ready, Some(true));
    assert_eq!(requirements.missing_structures, ["0xCA9257EB"]);
    assert_eq!(requirements.upgrade, "missing");
    offer.upgrade = UpgradeRequirement::Met;
    assert_eq!(
        training_option(&offer).unwrap().disabled_reason.as_deref(),
        Some("需要科技中心")
    );
    offer.missing_structures.clear();
    assert!(training_option(&offer).unwrap().disabled_reason.is_none());
    offer.producer_ready = None;
    let unknown = training_option(&offer).unwrap();
    assert_eq!(unknown.requirements.unwrap().producer_ready, None);
    assert_eq!(
        unknown.disabled_reason.as_deref(),
        Some("生产建筑状态暂不可读")
    );
}

pub(super) fn building(building: ra3_agent_game::Building, enemy: bool) -> Building {
    let publish_weapon =
        !enemy || building.local_visibility == Some(ra3_agent_game::Visibility::Visible);
    let trainable = (!building.options.is_empty()).then(|| {
        building
            .options
            .iter()
            .filter_map(training_option)
            .collect()
    });
    Building {
        object: world_object(building.object, publish_weapon),
        structure_ready: building.structure_ready,
        weapon_mode: building.weapon_mode.filter(|_| publish_weapon),
        local_visibility: building.local_visibility.map(Into::into),
        instance_id: (building.object_id != 0 && building.object_id != u32::MAX)
            .then(|| building.object_id.to_string()),
        trainable,
        native_control: building.control.map(|control| BuildingControl {
            clearance: control.clearance.map(|state| match state {
                ra3_agent_game::Clearance::Available => "available",
                ra3_agent_game::Clearance::Researching => "researching",
                ra3_agent_game::Clearance::Unlocked => "unlocked",
            }),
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

#[test]
fn publishes_structure_readiness_independently_of_building_controls() {
    use ra3_agent_game as game;
    for ready in [None, Some(false), Some(true)] {
        let post = game::Building {
            object_id: 326,
            object: game::WorldObject {
                template_hash: 0x0C30_40FF,
                name: "指挥哨站",
                position: [0.; 3],
                health: Some(game::Health {
                    current: 2000.,
                    max: 2000.,
                }),
                veterancy: None,
                shrunk: None,
                no_attack: None,
            },
            local_visibility: None,
            weapon_mode: None,
            structure_ready: ready,
            production: None,
            options: Vec::new(),
            control: None,
        };
        let json = serde_json::to_value(building(post, false)).unwrap();
        assert_eq!(
            json.get("structureReady"),
            ready.map(serde_json::Value::Bool).as_ref()
        );
        assert!(json.get("nativeControl").is_none());
    }
}

impl From<ra3_agent_game::NativeCapabilities> for NativeCapabilities {
    fn from(control: ra3_agent_game::NativeCapabilities) -> Self {
        use ra3_agent_game::Stance as GameStance;
        Self {
            direct_attack: control.direct_attack.then_some(true),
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
                    target: ability.target.into(),
                })
                .collect(),
        }
    }
}

#[cfg(test)]
#[test]
fn attack_capability_requires_a_live_local_unit_and_game_support() {
    use ra3_agent_game as game;
    let published = |local, object_id, current, containment, direct_attack| {
        let unit = game::Unit {
            object_id,
            faction: game::Faction::Allies,
            pose: Some(game::UnitPose {
                facing: Some(0.),
                over_water: false,
                submerged: None,
                airborne: Some(false),
            }),
            object: game::WorldObject {
                template_hash: 0x139CBC97,
                name: "维和步兵",
                position: [0.; 3],
                health: Some(game::Health { current, max: 150. }),
                veterancy: Some(3),
                shrunk: Some(false),
                no_attack: Some(false),
            },
            local_visibility: None,
            weapon_mode: None,
            native_control: Some(game::NativeCapabilities {
                direct_attack,
                stance: None,
                mode: None,
                abilities: &[],
            }),
            target_kind: None,
            containment,
            container_id: None,
            can_unload: false,
        };
        let mapped = unit_telemetry(unit, local, None);
        assert_eq!(
            mapped.pose.is_some(),
            object_id != 0 && containment.is_none()
        );
        assert_eq!(mapped.object.veterancy, Some(3));
        assert_eq!(mapped.object.shrunk, Some(false));
        mapped.native_control.unwrap().direct_attack
    };
    assert_eq!(published(true, 1, 100., None, true), Some(true));
    assert_eq!(published(true, 1, 100., None, false), None);
    assert_eq!(published(false, 1, 100., None, true), None);
    assert_eq!(published(true, 0, 100., None, true), None);
    assert_eq!(published(true, 1, 0., None, true), None);
    assert_eq!(
        published(true, 1, 100., Some(game::Containment::Transported), true),
        None
    );
}
