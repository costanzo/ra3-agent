#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Stance {
    Guard = 0,
    Aggressive = 1,
    HoldGround = 2,
    HoldFire = 3,
}

pub const ATTACK_DOG: u32 = 0xDDFC_28DE;

/// Conservative order limits in world units. The game decides weapon reach.
pub fn attack_range(template_hash: u32) -> Option<f64> {
    match template_hash {
        0x139C_BC97 => Some(125.0),
        0x9C5D_3BB8 => Some(195.0),
        ATTACK_DOG => Some(90.0),
        // A Vindicator can be tasked from its airfield. This is a mission
        // distance limit, not the weapon's release distance.
        0xB74F_8348 => Some(16_384.0),
        _ => None,
    }
}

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
