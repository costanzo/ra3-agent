//! Production options from the RA3 Mod SDK command sets, keyed by Steam template hash.

use super::buildings;
pub(crate) use super::buildings::ALLIED_REFINERY;
use crate::model::ProductionOption;
use std::collections::HashSet;

pub(crate) const ALLIED_TECH2: u32 = 0xB0AD_E8C1;
pub(crate) const ALLIED_TECH3: u32 = 0xC286_8D5F;

const fn unit(template_hash: u32, base_cost: i32) -> ProductionOption {
    ProductionOption {
        template_hash,
        base_cost,
        structure: false,
    }
}

const fn structure(template_hash: u32, base_cost: i32) -> ProductionOption {
    ProductionOption {
        template_hash,
        base_cost,
        structure: true,
    }
}

pub(crate) fn options(producer: u32) -> &'static [ProductionOption] {
    match buildings::canonical_id(producer) {
        0x61A093F6 => ALLIED_CONSTRUCTION_YARD,
        0x5B3008B7 => ALLIED_AIRFIELD,
        0x509BD329 => ALLIED_BARRACKS,
        0x7848F598 => ALLIED_NAVAL_YARD,
        0x8209C058 => ALLIED_WAR_FACTORY,
        0xC16FF13F => SOVIET_CONSTRUCTION_YARD,
        0xA01D437D => SOVIET_CONSTRUCTION_YARD.split_last().unwrap().1,
        0xD25BB962 => SOVIET_AIRFIELD,
        0x80D4EA1E => SOVIET_BARRACKS,
        0x6E1ABB35 => SOVIET_NAVAL_YARD,
        0xD50C222E => SOVIET_WAR_FACTORY,
        0x356FA3A9 => JAPAN_CONSTRUCTION_YARD,
        0x04F32965 => JAPAN_BARRACKS,
        0x263DA9AF => JAPAN_NAVAL_YARD,
        0xA689B39A => JAPAN_WAR_FACTORY,
        _ => &[],
    }
}

#[derive(Default)]
pub(crate) struct CompletedStructures(HashSet<u32>);

impl CompletedStructures {
    pub(crate) fn insert(&mut self, template: u32) {
        self.0.insert(buildings::canonical_id(template));
    }

    pub(crate) fn missing_for(&self, template: u32) -> Option<u32> {
        required_structures(template)
            .iter()
            .copied()
            .find(|id| !self.0.contains(id))
    }
}

// GameDependency in the EA RA3 Mod SDK v3. Each listed canonical ID is required.
fn required_structures(template: u32) -> &'static [u32] {
    match template {
        0x89B86E3D => &[0x61A093F6],
        ALLIED_REFINERY | 0x5B3008B7 | 0xEE3E07BD => &[0x89B86E3D],
        0x8209C058 | 0x7848F598 => &[ALLIED_REFINERY],
        0xCA9257EB => &[0x5B3008B7, ALLIED_REFINERY],
        0x69B62705 => &[0xCA9257EB, 0x89B86E3D],
        0xFD87E82A | 0x95D6E965 | 0x53E0EB12 => &[0xCA9257EB],
        0xC45AAEAB | 0x4DF5F9C1 | 0x1769BE29 => &[0xCF8D9F20],
        0xD50C222E | 0x6E1ABB35 | 0x524BBD01 => &[0xC45AAEAB],
        0xD25BB962 | 0xB7377639 | 0xFA1F6466 | 0x3E11865D | 0x8D0A384A | 0x94B3590B => {
            &[0x524BBD01]
        }
        0xD20552E1 | 0x856C9DD6 | 0xFFA811AE | 0x174F874F | 0xBCEF51B9 | 0x821381DE
        | 0x9E45383C => &[0xB7377639],
        0x92718B35 => &[0x6E1ABB35],
        0xBB686AE1 => &[0xD50C222E],
        0xC6B3F8AA => &[0x356FA3A9],
        0xFF4A8B60 => &[0x309480DD],
        0xA02E31D3 | 0xF0455D99 | 0x78D3E32C | 0x1F496B6B => &[0x5D02B20C],
        0x2412FB82 => &[0x309480DD, 0xD20CC8DE],
        0x5FC93021 | 0x5C1C0F0F => &[0xD20CC8DE],
        _ => &[],
    }
}

// A higher upgrade in the same producer family also satisfies its lower tier.
pub(crate) fn required_upgrade(template: u32) -> Option<(&'static [u32], &'static str)> {
    Some(match template {
        0x509D5101 | 0x4AA5D515 | 0x5AE534FC | 0x07B91527 => {
            (&[ALLIED_TECH2, ALLIED_TECH3], "需要二级盟军许可")
        }
        0x83D5A86B | 0x53E0EB12 | 0x09705D80 | 0xD48ED838 | 0x52BFE9C5 => {
            (&[ALLIED_TECH3], "需要三级盟军许可")
        }
        0xA768E216 => (&[0xBF3B8DE8, 0x3C7E2488], "需要道场升级至二级"),
        0xD81C1012 | 0x6586A5A0 => (&[0x3C7E2488], "需要道场升级至三级"),
        0xBA8E535F | 0xB142DEC6 | 0x1A2CA9AB => (&[0x7EEF69F2, 0xB8E633CF], "需要船坞升级至二级"),
        0xFC5E3314 => (&[0xB8E633CF], "需要船坞升级至三级"),
        0xCEB7DA1F | 0x6E8C5FFF => (&[0x17C0F29C, 0xCF864AD9], "需要机甲工厂升级至二级"),
        0x59908E62 | 0x90B81D3C => (&[0xCF864AD9], "需要机甲工厂升级至三级"),
        _ => return None,
    })
}

const ALLIED_CONSTRUCTION_YARD: &[ProductionOption] = &[
    structure(0x89B86E3D, 800), // AlliedPowerPlant
    structure(0x509BD329, 500), // AlliedBarracks
    structure(ALLIED_REFINERY, 2000),
    structure(0x8209C058, 2000), // AlliedWarFactory
    structure(0x7848F598, 1000), // AlliedNavalYard
    structure(0x5B3008B7, 1000), // AlliedAirfield
    structure(0xCA9257EB, 1500), // AlliedTechStructure
    structure(0x296799CF, 10),   // AlliedWallPiece
    structure(0xEE3E07BD, 800),  // AlliedBaseDefense
    structure(0x69B62705, 1200), // AlliedBaseDefenseAdvanced
    structure(0xFD87E82A, 1500), // AlliedSuperWeapon
    structure(0x95D6E965, 2500), // AlliedSuperWeaponAdvanced
];

const ALLIED_AIRFIELD: &[ProductionOption] = &[
    unit(0xB74F8348, 1200), // AlliedAntiGroundAircraft
    unit(0x3C82B910, 1000), // AlliedFighterAircraft
    unit(0x509D5101, 1600), // AlliedSupportAircraft
    unit(0x83D5A86B, 2000), // AlliedBomberAircraft
];

const ALLIED_BARRACKS: &[ProductionOption] = &[
    unit(0xDDFC28DE, 200),  // AlliedScoutInfantry
    unit(0x139CBC97, 200),  // AlliedAntiInfantryInfantry
    unit(0x9C5D3BB8, 300),  // AlliedAntiVehicleInfantry
    unit(0xE1E9179B, 500),  // AlliedEngineer
    unit(0x4AA5D515, 1000), // AlliedInfiltrationInfantry
    unit(0x53E0EB12, 2000), // AlliedCommandoTech1
];

const ALLIED_NAVAL_YARD: &[ProductionOption] = &[
    unit(0x75288D70, 1000), // AlliedMiner_Naval
    unit(0x8ACA3F75, 750),  // AlliedAntiNavalScout
    unit(0x1C331EB6, 750),  // AlliedAntiInfantryVehicle
    unit(0x2E211A99, 900),  // AlliedAntiAirShip
    unit(0x5AE534FC, 1800), // AlliedAntiNavyShipTech1
    unit(0x09705D80, 2000), // AlliedAntiStructureShip
    unit(0x648D1440, 5000), // AlliedMCV_Naval
];

const ALLIED_WAR_FACTORY: &[ProductionOption] = &[
    unit(0x2A196E71, 1000), // AlliedMiner
    unit(0x4068B3D7, 750),  // AlliedAntiInfantryVehicle_Ground
    unit(0xBB06395A, 900),  // AlliedAntiAirVehicleTech1
    unit(0x07B91527, 950),  // AlliedAntiVehicleVehicleTech1
    unit(0xD48ED838, 1400), // AlliedAntiStructureVehicle
    unit(0x52BFE9C5, 1600), // AlliedAntiVehicleVehicleTech3
    unit(0x28DA574E, 5000), // AlliedMCV
];

const SOVIET_CONSTRUCTION_YARD: &[ProductionOption] = &[
    structure(0xA82CF003, 10),   // SovietWallPiece
    structure(0xCF8D9F20, 800),  // SovietPowerPlant
    structure(0x80D4EA1E, 500),  // SovietBarracks
    structure(0xC45AAEAB, 2000), // SovietRefinery
    structure(0xD50C222E, 2000), // SovietWarFactory
    structure(0x6E1ABB35, 1000), // SovietNavalYard
    structure(0xD25BB962, 1000), // SovietAirfield
    structure(0x524BBD01, 2000), // SovietPowerPlantAdvanced
    structure(0xB7377639, 3000), // SovietTechStructure
    structure(0x4DF5F9C1, 800),  // SovietBaseDefenseGround
    structure(0x1769BE29, 800),  // SovietBaseDefenseAir
    structure(0xFA1F6466, 1500), // SovietBaseDefenseAdvanced
    structure(0xD20552E1, 1500), // SovietSuperWeapon
    structure(0x856C9DD6, 2500), // SovietSuperWeaponAdvanced
    structure(0xA01D437D, 1500), // SovietCrane
];

const SOVIET_AIRFIELD: &[ProductionOption] = &[
    unit(0x40ACAD6D, 1200), // SovietAntiGroundAircraft
    unit(0x7F54CED1, 1000), // SovietFighterAircraft
    unit(0xFFA811AE, 2500), // SovietBomberAircraft
];

const SOVIET_BARRACKS: &[ProductionOption] = &[
    unit(0x33026FA1, 225),  // SovietScoutInfantry
    unit(0x19AB11AF, 100),  // SovietAntiInfantryInfantry
    unit(0x2C358C61, 400),  // SovietAntiVehicleInfantry
    unit(0xA08AABD3, 500),  // SovietEngineer
    unit(0x3E11865D, 750),  // SovietHeavyAntiVehicleInfantry
    unit(0x174F874F, 2000), // SovietCommandoTech1
];

const SOVIET_NAVAL_YARD: &[ProductionOption] = &[
    unit(0x951764B9, 1400), // SovietMiner_Naval
    unit(0x92718B35, 1200), // SovietSurveyor_Naval
    unit(0xAFF62E78, 1000), // SovietAntiNavyShipTech1
    unit(0xCCBD2C91, 900),  // SovietAntiAirShip
    unit(0x8D0A384A, 1800), // SovietAntiNavyShipTech2
    unit(0xBCEF51B9, 2000), // SovietAntiStructureShip
    unit(0x1545FAC2, 5000), // SovietMCV_Naval
];

const SOVIET_WAR_FACTORY: &[ProductionOption] = &[
    unit(0xF6DAC2A4, 1400), // SovietMiner
    unit(0xBB686AE1, 1200), // SovietSurveyor
    unit(0xD741D327, 600),  // SovietScoutVehicle
    unit(0x60F0B4E9, 900),  // SovietAntiInfantryVehicle
    unit(0x522BCB61, 900),  // SovietAntiAirShip_Ground
    unit(0x94B3590B, 1000), // SovietAntiVehicleVehicleTech1
    unit(0x821381DE, 1200), // SovietAntiStructureVehicle
    unit(0x9E45383C, 2000), // SovietAntiVehicleVehicleTech3
    unit(0xAF4C0DA5, 5000), // SovietMCV
];

const JAPAN_CONSTRUCTION_YARD: &[ProductionOption] = &[
    structure(0xF8C50039, 10), // JapanWallPiece
    unit(0xC6B3F8AA, 800),     // JapanPowerPlantEgg
    unit(0x57F07A3A, 500),     // JapanBarracksEgg
    unit(0xFF4A8B60, 2500),    // JapanRefineryEgg
    unit(0xA02E31D3, 2000),    // JapanWarFactoryEgg
    unit(0xF0455D99, 1000),    // JapanNavalYardEgg
    unit(0x78D3E32C, 2500),    // JapanTechStructureEgg
    unit(0x1F496B6B, 800),     // JapanBaseDefenseEgg
    unit(0x2412FB82, 1400),    // JapanBaseDefenseAdvancedEgg
    unit(0x5FC93021, 1500),    // JapanSuperWeaponEgg
    unit(0x5C1C0F0F, 2500),    // JapanSuperWeaponAdvancedEgg
];

const JAPAN_BARRACKS: &[ProductionOption] = &[
    unit(0x12E7D7A4, 300),  // JapanScoutInfantry
    unit(0x0FB02C55, 150),  // JapanAntiInfantryInfantry
    unit(0x7D0549DD, 300),  // JapanAntiVehicleInfantry
    unit(0x20DBDFCC, 500),  // JapanEngineer
    unit(0xA768E216, 1000), // JapanInfiltrationInfantry
    unit(0xD81C1012, 900),  // JapanAntiVehicleInfantryTech3
    unit(0x6586A5A0, 2000), // JapanCommandoTech1
];

const JAPAN_NAVAL_YARD: &[ProductionOption] = &[
    unit(0xE27A88A0, 1400), // JapanMiner_Naval
    unit(0xCEDA61FD, 800),  // JapanNavyScoutShip
    unit(0xBA8E535F, 1000), // JapanAntiVehicleVehicleTech1_Naval
    unit(0xB142DEC6, 1100), // JapanAntiAirShip
    unit(0x1A2CA9AB, 1800), // JapanAntiVehicleShip
    unit(0xFC5E3314, 2200), // JapanAntiStructureShip
    unit(0xD2ECDA2C, 5000), // JapanMCV_Naval
];

const JAPAN_WAR_FACTORY: &[ProductionOption] = &[
    unit(0x92CDE50F, 1400), // JapanMiner
    unit(0x1791E072, 500),  // JapanLightTransportVehicle
    unit(0xC3986ED4, 800),  // JapanAntiInfantryVehicle
    unit(0xCEB7DA1F, 1000), // JapanAntiVehicleVehicleTech1
    unit(0x6E8C5FFF, 1200), // JapanAntiAirVehicleTech1
    unit(0x59908E62, 2000), // JapanAntiVehicleVehicleTech3
    unit(0x90B81D3C, 1800), // JapanAntiStructureVehicle
    unit(0x1C2EF767, 5000), // JapanMCV
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_producer_option_and_prerequisite_resolves_in_the_catalogs() {
        for producer in [
            0x61A093F6, 0x5B3008B7, 0x509BD329, 0x7848F598, 0x8209C058, 0xC16FF13F, 0xA01D437D,
            0xD25BB962, 0x80D4EA1E, 0x6E1ABB35, 0xD50C222E, 0x356FA3A9, 0x04F32965, 0x263DA9AF,
            0xA689B39A,
        ] {
            assert!(
                buildings::name(producer).is_some(),
                "producer {producer:#x}"
            );
            assert!(!options(producer).is_empty(), "producer {producer:#x}");
            for &option in options(producer) {
                assert!(option.name().is_some(), "option {option:?}");
                for &id in required_structures(option.template_hash) {
                    assert_eq!(buildings::canonical_id(id), id);
                    assert!(buildings::name(id).is_some(), "prerequisite {id:#x}");
                }
            }
        }
    }

    #[test]
    fn producer_variants_offer_the_same_options() {
        for (variant, canonical) in [
            (0xECFE8555, 0x61A093F6),
            (0x3A752092, 0xA01D437D),
            (0x144D8BAC, 0xA689B39A),
        ] {
            assert_eq!(buildings::canonical_id(variant), canonical);
            assert_eq!(buildings::name(variant), buildings::name(canonical));
            assert!(
                options(variant)
                    .iter()
                    .map(|o| o.template_hash)
                    .eq(options(canonical).iter().map(|o| o.template_hash))
            );
        }
    }

    #[test]
    fn prerequisites_accept_variants_and_require_all_buildings_of_the_right_faction() {
        let mut completed = CompletedStructures::default();
        let allied_tech_center = 0xCA9257EB;
        completed.insert(0xA6449D0A); // Soviet refinery
        assert_eq!(completed.missing_for(allied_tech_center), Some(0x5B3008B7));
        completed.insert(0x02463532); // Allied airfield variant
        assert_eq!(
            completed.missing_for(allied_tech_center),
            Some(ALLIED_REFINERY)
        );
        completed.insert(0xD28A8AB1); // Allied refinery variant
        assert_eq!(completed.missing_for(allied_tech_center), None);
    }
}
