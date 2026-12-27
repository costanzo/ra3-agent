#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Stance {
    Guard = 0,
    Aggressive = 1,
    HoldGround = 2,
    HoldFire = 3,
}

pub const ATTACK_DOG: u32 = 0xDDFC_28DE;

// Conservative order limits in world units. The game decides weapon reach.
include!(concat!(env!("OUT_DIR"), "/ranges.rs"));

#[derive(Clone, Debug, PartialEq)]
pub enum UnitOrder {
    Move([i32; 2]),
    MoveTo([f32; 3]),
    Attack {
        player_id: u32,
        target_id: u32,
        building: bool,
    },
    SetStance(Stance),
    SetMode {
        alternate: bool,
    },
    UseAbility {
        id: String,
        target: crate::AbilityTarget,
    },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ProductionOrder {
    UpgradeClearance,
    Sell,
    Repair {
        enabled: bool,
    },
    Queue {
        template_hash: u32,
        batch: bool,
    },
    Place {
        template_hash: u32,
        position: [f32; 3],
        /// World-space radians. None preserves the producer's orientation.
        facing: Option<f32>,
    },
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AbilityTarget {
    None,
    Position([f32; 3]),
    Unit(u32),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TargetKind {
    None,
    Position,
    EnemyVehicle,
    Infantry,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetUnitKind {
    Infantry,
    Vehicle,
    Aircraft,
}

/// Only a confirmed building may use `None`. Reject units with unknown kinds
/// before calling. Existing anti-air orders cover flying forms and drones,
/// but dedicated aircraft targets are reserved for air-only attackers.
pub fn attack_target_limit(
    id: u32,
    kind: Option<TargetUnitKind>,
    airborne_form: bool,
) -> Option<f64> {
    if id == ATTACK_DOG && kind != Some(TargetUnitKind::Infantry) {
        return None;
    }
    let airborne = match kind {
        None => false,
        Some(TargetUnitKind::Aircraft) if !air_only(id) => return None,
        Some(TargetUnitKind::Aircraft) => true,
        Some(_) => airborne_form,
    };
    attack_limit(id, airborne)
}

#[derive(Clone, Copy, Debug)]
pub struct Ability {
    pub id: &'static str,
    pub label: &'static str,
    pub target: TargetKind,
    #[cfg(any(windows, test))]
    pub(crate) dispatch: AbilityDispatch,
}

#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug)]
pub(crate) enum AbilityDispatch {
    Power { hash: u32, target_type: u32 },
    Unload,
}
