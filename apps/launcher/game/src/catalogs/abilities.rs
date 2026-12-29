//! Unit abilities for all factions from the shared game catalog.
//! IDs of special powers are the SAGE hashes of their lowercase asset names.

use crate::model::{Ability, AbilityDispatch as Dispatch, TargetKind, TargetUnitKind};

const fn power(
    id: &'static str,
    label: &'static str,
    target: TargetKind,
    hash: u32,
    target_type: u32,
) -> Ability {
    Ability {
        id,
        label,
        target,
        dispatch: Dispatch::Power { hash, target_type },
    }
}

include!(concat!(env!("OUT_DIR"), "/abilities.rs"));

pub(crate) fn has_airborne_form(template: u32) -> bool {
    matches!(template, 0xC398_6ED4 | 0x6E8C_5FFF | 0xB142_DEC6)
}

pub(crate) fn is_aircraft(kind_low: u32) -> bool {
    kind_low & (1 << 14) != 0
}

pub(crate) fn target_unit_kind(
    template: u32,
    kind_low: u32,
    kind_vehicle: u32,
) -> Option<TargetUnitKind> {
    // KindOf indexes for INFANTRY, AIRCRAFT, HUGE_VEHICLE and VEHICLE.
    if kind_low & (1 << 10) != 0 {
        return Some(TargetUnitKind::Infantry);
    }
    // A transforming vehicle's template alone cannot confirm it is airborne.
    if is_aircraft(kind_low) && !has_airborne_form(template) {
        return Some(TargetUnitKind::Aircraft);
    }
    let is_vehicle = kind_low & (1 << 15) != 0 || kind_vehicle & (1 << (204 % 32)) != 0;
    is_vehicle.then_some(TargetUnitKind::Vehicle)
}
