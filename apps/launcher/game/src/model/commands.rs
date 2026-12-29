#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Stance {
    Guard = 0,
    Aggressive = 1,
    HoldGround = 2,
    HoldFire = 3,
}

pub const ATTACK_DOG: u32 = 0xDDFC_28DE;

#[derive(Clone, Copy, Default)]
pub struct WeaponState {
    pub alternate: bool,
    pub veterancy: Option<u8>,
    pub shrunk: bool,
}

// Each pair is (base order limit, XML weapon reach), in world units.
struct WeaponLimits {
    ground: (u32, u32),
    air: Option<(u32, u32)>,
    minimum: u32,
    air_only: bool,
    vehicle: bool,
}

include!(concat!(env!("OUT_DIR"), "/ranges.rs"));

impl WeaponLimits {
    fn orders(&self, airborne: bool, state: WeaponState) -> Option<std::ops::RangeInclusive<f64>> {
        let (base, reach) = if airborne {
            self.air?
        } else if !self.air_only {
            self.ground
        } else {
            return None;
        };
        // Never scale an approach or sortie limit as though it were a weapon.
        let maximum = if state.veterancy == Some(3) {
            f64::from(base).max(f64::from(reach) * HEROIC_RANGE)
        } else {
            f64::from(base)
        };
        let minimum = if self.air_only {
            0.
        } else {
            f64::from(self.minimum)
        };
        let size = if self.vehicle && state.shrunk {
            SHRUNK_RANGE
        } else {
            1.
        };
        Some(minimum..=maximum * size)
    }
}

/// Legacy primary order limits. Use attack_target_range for a live attacker.
pub fn attack_range(id: u32) -> Option<f64> {
    Some(f64::from(weapon_limits(id, false)?.ground.0))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MoveMode {
    Attack,
    Assault,
    Force,
    Reverse,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RouteMode {
    Waypoints,
    Patrol,
    Plan,
}

#[derive(Clone, Debug, PartialEq)]
pub enum UnitOrder {
    /// A single shared player order. Members exclude the primary actor.
    Group {
        members: Vec<u32>,
        order: Box<UnitOrder>,
    },
    /// Closed batch, one explicit local actor per move or attack.
    Route {
        mode: RouteMode,
        steps: Vec<(u32, UnitOrder)>,
    },
    Move([i32; 2]),
    MoveTo([f32; 3]),
    TacticalMove {
        mode: MoveMode,
        position: [f32; 3],
    },
    Stop,
    Scatter,
    Formation {
        members: Vec<u32>,
        position: [f32; 3],
        angle: f32,
        columns: u32,
    },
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
    Rally([f32; 3]),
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
pub fn attack_target_range(
    id: u32,
    kind: Option<TargetUnitKind>,
    airborne_form: bool,
    state: WeaponState,
) -> Option<std::ops::RangeInclusive<f64>> {
    let weapon = weapon_limits(id, state.alternate)?;
    if id == ATTACK_DOG && kind != Some(TargetUnitKind::Infantry) {
        return None;
    }
    let airborne = match kind {
        None => false,
        Some(TargetUnitKind::Aircraft) if !weapon.air_only => return None,
        Some(TargetUnitKind::Aircraft) => true,
        Some(_) => airborne_form,
    };
    weapon.orders(airborne, state)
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
