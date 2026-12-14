#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Stance {
    Guard = 0,
    Aggressive = 1,
    HoldGround = 2,
    HoldFire = 3,
}

#[derive(Clone, Debug, PartialEq)]
pub enum UnitOrder {
    Move([i32; 2]),
    MoveTo([f32; 3]),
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

/// A click in physical pixels in the game client.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Click {
    Left(u16, u16),
    Right(u16, u16),
}

#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug)]
pub struct Ability {
    pub id: &'static str,
    pub label: &'static str,
    pub target: TargetKind,
    pub(crate) dispatch: AbilityDispatch,
}

#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug)]
pub(crate) enum AbilityDispatch {
    Power { hash: u32, target_type: u32 },
    Unload,
}
