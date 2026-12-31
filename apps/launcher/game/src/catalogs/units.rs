//! Playable unit templates derived from the EA Red Alert 3 Mod SDK v3.
//!
//! Includes selectable faction units in XMLFiles/*/Units, their mobile form
//! variants, and the Empire's mobile cores in XMLFiles/Japan/Eggs. Entries use
//! the SAGE hash of the lower-case GameObject ID.

use super::WeaponLimits;
use crate::model::{Ability, Faction};

pub(super) struct UnitDefinition<'a> {
    pub name: &'a str,
    pub faction: Faction,
    pub submarine: bool,
    pub water_vehicle: bool,
    pub mode: Option<ToggleMode<'a>>,
    pub primary: Option<WeaponLimits>,
    pub alternate: Option<WeaponLimits>,
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    pub abilities: Vec<Ability<'a>>,
}

#[derive(Clone, Copy)]
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub(crate) struct ToggleMode<'a> {
    pub normal: &'a str,
    pub alternate: &'a str,
    pub power_hash: u32,
}

pub(crate) fn name(hash: u32) -> Option<&'static str> {
    template(hash).map(|(name, _)| name)
}

pub(crate) fn template(hash: u32) -> Option<(&'static str, Faction)> {
    let unit = super::catalog().units.get(&hash)?;
    Some((unit.name, unit.faction))
}

#[cfg(any(windows, test))]
pub(crate) fn is_submarine(id: u32) -> bool {
    super::catalog()
        .units
        .get(&id)
        .is_some_and(|unit| unit.submarine)
}

#[cfg(any(windows, test))]
pub(crate) fn toggle_mode(id: u32) -> Option<ToggleMode<'static>> {
    super::catalog().units.get(&id)?.mode
}

// SpecialPower_KamikazeAttack also allows some structures and neutral objects.
// Only enemy unit handles have a verified targeting path here.
pub fn can_target_kamikaze(
    template: u32,
    over_water: bool,
    airborne: Option<bool>,
    submerged: Option<bool>,
) -> bool {
    let Some(unit) = super::catalog().units.get(&template) else {
        return false;
    };
    unit.water_vehicle
        && over_water
        && airborne == Some(false)
        && submerged != Some(true)
        && (!unit.submarine || submerged == Some(false))
}

#[cfg(test)]
#[test]
fn unit_ability_targets_agree_with_their_catalog_metadata() {
    use super::abilities;
    use crate::model::{AbilityDispatch, TargetKind};

    for &template in super::catalog().units.keys() {
        for ability in abilities::for_unit(template) {
            match ability.dispatch {
                AbilityDispatch::Unload => assert_eq!(ability.target, TargetKind::None),
                AbilityDispatch::Power { hash, target_type } => {
                    assert_ne!(hash, 0, "{}", ability.id);
                    assert!(
                        matches!(
                            (ability.target, target_type),
                            (TargetKind::None, 4)
                                | (TargetKind::Position, 0 | 1 | 3)
                                | (TargetKind::EnemyVehicle | TargetKind::Infantry, 2)
                        ),
                        "{}",
                        ability.id
                    );
                }
            }
        }
    }
}

#[cfg(test)]
#[test]
fn mobile_cores_and_deployment_vehicles_share_the_existing_position_power() {
    use super::{abilities, production};
    use crate::model::{AbilityDispatch, TargetKind};

    let cores = production::options(0x356F_A3A9)
        .iter()
        .filter(|option| !option.structure)
        .map(|option| option.template_hash);
    assert_eq!(cores.clone().count(), 10);
    let land_and_naval = [
        [0x28DA_574E, 0x648D_1440], // Allied MCV
        [0xAF4C_0DA5, 0x1545_FAC2], // Soviet MCV
        [0x1C2E_F767, 0xD2EC_DA2C], // Imperial MCV
        [0x2A19_6E71, 0x7528_8D70], // Prospector
        [0xBB68_6AE1, 0x9271_8B35], // Sputnik
    ];
    for id in cores.chain(land_and_naval.into_iter().flatten()) {
        let deploy = abilities::for_unit(id)
            .iter()
            .find(|ability| ability.id == "deploy")
            .unwrap_or_else(|| panic!("missing deploy at {id:#x}"));
        assert_eq!(deploy.target, TargetKind::Position);
        assert!(matches!(
            deploy.dispatch,
            AbilityDispatch::Power {
                hash: 0xCD75_4906,
                target_type: 1
            }
        ));
    }
}
