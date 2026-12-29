use super::super::{
    capabilities as unit_orders,
    layout::{FACING, MODULES, OBJECT_ID, TEMPLATE, TEMPLATE_HASH},
    object_details, unit_modes, units,
};
use super::{
    Order,
    profile::{MOVE_SLOT, Profile},
    protocol::*,
};
use crate::{
    catalogs::production as production_catalog,
    memory::{read_value, word},
    model::{
        AbilityDispatch as Dispatch, AbilityTarget, InputError, LocalMatch, ProductionOrder,
        TargetKind, UnitOrder,
    },
};
use std::io;

pub(super) struct Actor<'a> {
    pub address: u32,
    pub thing: &'a [u8],
    pub expected: &'a LocalMatch,
    pub target: Option<u32>,
    /// A group may include an actor already at its destination, and a
    /// waypoint can return to the actor's current position.
    pub batched: bool,
}

pub(super) fn encode(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    actor: &Actor<'_>,
    profile: &Profile,
    order: Order,
) -> Result<(u32, [u32; 6]), InputError> {
    let (address, thing) = (actor.address, actor.thing);
    let object_id = word(thing, OBJECT_ID);
    Ok(match order {
        Order::SelectProtocol(_)
        | Order::Unit(UnitOrder::Route { .. } | UnitOrder::Group { .. }) => {
            return Err(InputError::CommandRejected);
        }
        Order::Unit(UnitOrder::Attack {
            player_id,
            target_id,
            building,
        }) => (
            ATTACK,
            super::attack::arguments(read, base, actor, player_id, target_id, building)?,
        ),
        Order::Unit(
            movement @ (UnitOrder::Move(_)
            | UnitOrder::MoveTo(_)
            | UnitOrder::TacticalMove { .. }
            | UnitOrder::Formation { .. }
            | UnitOrder::Stop
            | UnitOrder::Scatter),
        ) => {
            let ai = word(thing, unit_orders::AI) as usize;
            let vtable = read_value(read, ai, 0).map_err(|_| InputError::CommandRejected)?;
            if read_value(read, vtable as usize, MOVE_SLOT).ok() != Some(profile.move_function) {
                return Err(InputError::CommandRejected);
            }
            let origin = units::position(thing);
            let [x, y, z] = origin;
            use crate::MoveMode;
            let (target, mode) = match &movement {
                UnitOrder::Stop => return Ok((MOVE, [0, 0, 0, STOP, 0, 0])),
                UnitOrder::Scatter => return Ok((MOVE, [0, 0, 0, SCATTER, 0, 0])),
                UnitOrder::Move([dx, dy]) => ([x + *dx as f32, y + *dy as f32, z], 0),
                UnitOrder::MoveTo(point) => (*point, 0),
                UnitOrder::Formation { position, .. } => (*position, 0),
                UnitOrder::TacticalMove { mode, position } => (
                    *position,
                    match mode {
                        MoveMode::Attack => ATTACK_MOVE,
                        MoveMode::Assault => ASSAULT_MOVE,
                        MoveMode::Force => FORCE_MOVE,
                        MoveMode::Reverse => REVERSE_MOVE,
                    },
                ),
                _ => unreachable!(),
            };
            if !target
                .into_iter()
                .all(|v| v.is_finite() && v.abs() <= 65_536.0)
                || (!actor.batched
                    && origin[..2] == target[..2]
                    && !matches!(movement, UnitOrder::Formation { .. }))
            {
                return Err(InputError::TargetUnavailable);
            }
            let [x, y, z] = target.map(f32::to_bits);
            if let UnitOrder::Formation {
                angle,
                columns,
                members,
                ..
            } = movement
            {
                (
                    FORMATION,
                    [x, y, z, angle.to_bits(), columns, members.len() as u32],
                )
            } else {
                (MOVE, [x, y, z, mode, 0, 0])
            }
        }
        Order::Unit(UnitOrder::SetStance(stance)) => {
            unit_orders::read_stance(read, base, address, thing)
                .ok_or(InputError::CommandRejected)?;
            (SET_STANCE, [stance as u32, 0, 0, 0, 0, 0])
        }
        Order::Unit(UnitOrder::SetMode { alternate }) => {
            let hash = read_value(read, word(thing, TEMPLATE) as usize, TEMPLATE_HASH as usize)
                .map_err(|_| InputError::UnitUnavailable)?;
            let mode = unit_modes::toggle_mode(hash).ok_or(InputError::CommandRejected)?;
            unit_orders::find_toggle(read, base, address, thing, mode)
                .ok_or(InputError::CommandRejected)?;
            (
                SET_MODE,
                [
                    mode.power_hash,
                    unit_orders::POWER_NO_TARGET,
                    0,
                    0,
                    0,
                    u32::from(alternate),
                ],
            )
        }
        Order::Unit(UnitOrder::UseAbility { id, target }) => {
            if id == "unload"
                && target == AbilityTarget::None
                && object_details::can_unload(read, base, address, thing)
            {
                return Ok((UNLOAD, [0; 6]));
            }
            let hash = read_value(read, word(thing, TEMPLATE) as usize, TEMPLATE_HASH as usize)
                .map_err(|_| InputError::UnitUnavailable)?;
            let ability = unit_orders::available_abilities(hash, thing)
                .iter()
                .find(|ability| ability.id == id)
                .ok_or(InputError::CommandRejected)?;
            let (hash, target_type) = match ability.dispatch {
                Dispatch::Power { hash, target_type } => (hash, target_type),
                Dispatch::Unload if target == AbilityTarget::None => (0, 0),
                Dispatch::Unload => return Err(InputError::TargetUnavailable),
            };
            match (ability.target, target) {
                (TargetKind::None, AbilityTarget::None) if hash == 0 => (UNLOAD, [0; 6]),
                (TargetKind::None, AbilityTarget::None) => {
                    (POWER_ON_SELF, [hash, target_type, 0, 0, 0, 0])
                }
                (TargetKind::Position, AbilityTarget::Position(position))
                    if position
                        .iter()
                        .all(|axis| axis.is_finite() && axis.abs() <= 65_536.0) =>
                {
                    let [x, y, z] = position.map(f32::to_bits);
                    let angle = word(thing, FACING);
                    if !f32::from_bits(angle).is_finite() {
                        return Err(InputError::TargetUnavailable);
                    }
                    (POWER_ON_LOCATION, [hash, target_type, x, y, z, angle])
                }
                (
                    TargetKind::EnemyVehicle | TargetKind::Infantry,
                    AbilityTarget::Unit(target_id),
                ) if target_id != 0 && target_id != u32::MAX && target_id != object_id => {
                    if id == "kamikaze" {
                        super::attack::check_kamikaze(read, base, actor, target_id)?;
                    }
                    (POWER_ON_OBJECT, [hash, target_type, target_id, 0, 0, 0])
                }
                _ => return Err(InputError::TargetUnavailable),
            }
        }
        Order::Production(ProductionOrder::Rally(position)) => {
            let hash = read_value(read, word(thing, TEMPLATE) as usize, TEMPLATE_HASH as usize)
                .map_err(|_| InputError::UnitUnavailable)?;
            if !production_catalog::options(hash)
                .iter()
                .any(|o| !o.structure)
                || !position.iter().all(|v| v.is_finite() && v.abs() <= 65_536.)
            {
                return Err(InputError::CommandRejected);
            }
            let [x, y, z] = position.map(f32::to_bits);
            (RALLY, [x, y, z, 0, 0, 0])
        }
        Order::Production(ProductionOrder::UpgradeClearance) => {
            let hash = read_value(read, word(thing, TEMPLATE) as usize, TEMPLATE_HASH as usize)
                .map_err(|_| InputError::UnitUnavailable)?;
            let queue = object_details::read_production(read, base, word(thing, MODULES))
                .ok_or(InputError::CommandRejected)?;
            if object_details::clearance(read, hash, address, thing, &queue)
                != Some(crate::Clearance::Available)
            {
                return Err(InputError::CommandRejected);
            }
            (
                UPGRADE_CLEARANCE,
                [production_catalog::ALLIED_TECH2, hash, 0, 0, 0, 0],
            )
        }
        Order::Production(ProductionOrder::Sell | ProductionOrder::Repair { .. }) => {
            let control = object_details::building_control(read, base, address, thing)
                .ok_or(InputError::CommandRejected)?;
            match order {
                Order::Production(ProductionOrder::Sell) if control.can_sell => (SELL, [0; 6]),
                Order::Production(ProductionOrder::Repair { enabled })
                    if control.repairing.is_some() =>
                {
                    (SET_REPAIR, [u32::from(enabled), 0, 0, 0, 0, 0])
                }
                _ => return Err(InputError::CommandRejected),
            }
        }
        Order::Production(order) => {
            let producer_hash =
                read_value(read, word(thing, TEMPLATE) as usize, TEMPLATE_HASH as usize)
                    .map_err(|_| InputError::UnitUnavailable)?;
            let hash = match order {
                ProductionOrder::Queue { template_hash, .. }
                | ProductionOrder::Place { template_hash, .. } => template_hash,
                _ => unreachable!("building maintenance has its own command path"),
            };
            let option = production_catalog::options(producer_hash)
                .iter()
                .find(|option| option.template_hash == hash)
                .ok_or(InputError::CommandRejected)?;
            match order {
                ProductionOrder::Queue { batch, .. } if !batch || !option.structure => (
                    QUEUE_PRODUCTION,
                    [
                        hash,
                        producer_hash,
                        u32::from(batch),
                        u32::from(option.structure),
                        0,
                        0,
                    ],
                ),
                ProductionOrder::Queue { .. } => return Err(InputError::CommandRejected),
                ProductionOrder::Place {
                    position, facing, ..
                } if option.structure
                    && position
                        .iter()
                        .all(|axis| axis.is_finite() && axis.abs() <= 65_536.0) =>
                {
                    let angle = facing.unwrap_or_else(|| f32::from_bits(word(thing, FACING)));
                    if !angle.is_finite() {
                        return Err(InputError::TargetUnavailable);
                    }
                    let [x, y, z] = position.map(f32::to_bits);
                    (
                        PLACE_STRUCTURE,
                        [hash, producer_hash, x, y, z, angle.to_bits()],
                    )
                }
                ProductionOrder::Place { .. } => return Err(InputError::TargetUnavailable),
                _ => unreachable!("building maintenance has its own command path"),
            }
        }
    })
}
