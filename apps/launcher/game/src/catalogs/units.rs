//! Playable unit templates derived from the EA Red Alert 3 Mod SDK v3.
//!
//! Includes selectable faction units in XMLFiles/*/Units, their mobile form
//! variants, and the Empire's mobile cores in XMLFiles/Japan/Eggs. Entries use
//! the SAGE hash of the lower-case GameObject ID and are ordered by hash.

use crate::model::Faction::{self, Allies, Japan, Soviet};

pub(crate) fn name(hash: u32) -> Option<&'static str> {
    template(hash).map(|(name, _)| name)
}

pub(crate) fn template(hash: u32) -> Option<(&'static str, Faction)> {
    TEMPLATES
        .binary_search_by_key(&hash, |&(id, _, _)| id)
        .ok()
        .map(|index| (TEMPLATES[index].1, TEMPLATES[index].2))
}

const TEMPLATES: &[(u32, &str, Faction)] = &[
    (0x07B91527, "守护者坦克", Allies), // AlliedAntiVehicleVehicleTech1
    (0x09705D80, "航空母舰", Allies),   // AlliedAntiStructureShip
    (0x0FB02C55, "帝国武士", Japan),    // JapanAntiInfantryInfantry
    (0x12E7D7A4, "爆裂无人机", Japan),  // JapanScoutInfantry
    (0x139CBC97, "维和步兵", Allies),   // AlliedAntiInfantryInfantry
    (0x1545FAC2, "苏联基地车", Soviet), // SovietMCV_Naval
    (0x174F874F, "娜塔莎", Soviet),     // SovietCommandoTech1
    (0x1791E072, "迅雷运输艇", Japan),  // JapanLightTransportVehicle
    (0x19AB11AF, "动员兵", Soviet),     // SovietAntiInfantryInfantry
    (0x1A2CA9AB, "薙刀巡洋舰", Japan),  // JapanAntiVehicleShip
    (0x1C2EF767, "帝国基地车", Japan),  // JapanMCV
    (0x1C331EB6, "激流 ACV", Allies),   // AlliedAntiInfantryVehicle
    (0x1F496B6B, "防卫者核心", Japan),  // JapanBaseDefenseEgg
    (0x20DBDFCC, "帝国工程师", Japan),  // JapanEngineer
    (0x2412FB82, "波能塔核心", Japan),  // JapanBaseDefenseAdvancedEgg
    (0x28DA574E, "盟军基地车", Allies), // AlliedMCV
    (0x2A196E71, "盟军采矿车", Allies), // AlliedMiner
    (0x2C358C61, "防空步兵", Soviet),   // SovietAntiVehicleInfantry
    (0x2E211A99, "水翼船", Allies),     // AlliedAntiAirShip
    (0x33026FA1, "战熊", Soviet),       // SovietScoutInfantry
    (0x3C82B910, "阿波罗战斗机", Allies), // AlliedFighterAircraft
    (0x3E11865D, "磁暴步兵", Soviet),   // SovietHeavyAntiVehicleInfantry
    (0x4068B3D7, "激流 ACV", Allies),   // AlliedAntiInfantryVehicle_Ground
    (0x40ACAD6D, "双刃直升机", Soviet), // SovietAntiGroundAircraft
    (0x4AA5D515, "间谍", Allies),       // AlliedInfiltrationInfantry
    (0x509D5101, "冷冻直升机", Allies), // AlliedSupportAircraft
    (0x522BCB61, "牛蛙载具", Soviet),   // SovietAntiAirShip_Ground
    (0x52BFE9C5, "幻影坦克", Allies),   // AlliedAntiVehicleVehicleTech3
    (0x53E0EB12, "谭雅", Allies),       // AlliedCommandoTech1
    (0x57F07A3A, "道场核心", Japan),    // JapanBarracksEgg
    (0x59908E62, "鬼王机甲", Japan),    // JapanAntiVehicleVehicleTech3
    (0x5AE534FC, "突击驱逐舰", Allies), // AlliedAntiNavyShipTech1
    (0x5C1C0F0F, "超能波毁灭装置核心", Japan), // JapanSuperWeaponAdvancedEgg
    (0x5FC93021, "纳米虫群核心", Japan), // JapanSuperWeaponEgg
    (0x60F0B4E9, "镰刀机甲", Soviet),   // SovietAntiInfantryVehicle
    (0x648D1440, "盟军基地车", Allies), // AlliedMCV_Naval
    (0x6586A5A0, "欧米茄百合子", Japan), // JapanCommandoTech1
    (0x6E8C5FFF, "打击者 VX", Japan),   // JapanAntiAirVehicleTech1
    (0x75288D70, "盟军采矿车", Allies), // AlliedMiner_Naval
    (0x78D3E32C, "纳米科技核心", Japan), // JapanTechStructureEgg
    (0x7D0549DD, "坦克杀手", Japan),    // JapanAntiVehicleInfantry
    (0x7F54CED1, "米格战斗机", Soviet), // SovietFighterAircraft
    (0x821381DE, "V4 火箭发射车", Soviet), // SovietAntiStructureVehicle
    (0x83D5A86B, "世纪轰炸机", Allies), // AlliedBomberAircraft
    (0x8ACA3F75, "海豚", Allies),       // AlliedAntiNavalScout
    (0x8D0A384A, "阿库拉潜艇", Soviet), // SovietAntiNavyShipTech2
    (0x8D1B7107, "基洛夫空艇", Soviet), // SovietBomberAircraft_Special
    (0x90B81D3C, "波能坦克", Japan),    // JapanAntiStructureVehicle
    (0x911C7E98, "磁暴坦克", Soviet),   // SovietAntiVehicleVehicleTech2
    (0x92718B35, "史普尼克勘探车", Soviet), // SovietSurveyor_Naval
    (0x92CDE50F, "帝国采矿车", Japan),  // JapanMiner
    (0x94B3590B, "铁锤坦克", Soviet),   // SovietAntiVehicleVehicleTech1
    (0x951764B9, "苏联采矿车", Soviet), // SovietMiner_Naval
    (0x9C5D3BB8, "标枪导弹兵", Allies), // AlliedAntiVehicleInfantry
    (0x9E45383C, "天启坦克", Soviet),   // SovietAntiVehicleVehicleTech3
    (0xA02E31D3, "机甲工厂核心", Japan), // JapanWarFactoryEgg
    (0xA08AABD3, "战斗工程师", Soviet), // SovietEngineer
    (0xA768E216, "忍者", Japan),        // JapanInfiltrationInfantry
    (0xAF4C0DA5, "苏联基地车", Soviet), // SovietMCV
    (0xAFF62E78, "电鳐快艇", Soviet),   // SovietAntiNavyShipTech1
    (0xB142DEC6, "海翼", Japan),        // JapanAntiAirShip
    (0xB74F8348, "维和轰炸机", Allies), // AlliedAntiGroundAircraft
    (0xBA8E535F, "海啸坦克", Japan),    // JapanAntiVehicleVehicleTech1_Naval
    (0xBB06395A, "多功能步兵战车", Allies), // AlliedAntiAirVehicleTech1
    (0xBB686AE1, "史普尼克勘探车", Soviet), // SovietSurveyor
    (0xBCEF51B9, "无畏级战舰", Soviet), // SovietAntiStructureShip
    (0xC3986ED4, "天狗机甲", Japan),    // JapanAntiInfantryVehicle
    (0xC6B3F8AA, "电厂核心", Japan),    // JapanPowerPlantEgg
    (0xCCBD2C91, "牛蛙载具", Soviet),   // SovietAntiAirShip
    (0xCEB7DA1F, "海啸坦克", Japan),    // JapanAntiVehicleVehicleTech1
    (0xCEDA61FD, "长枪迷你潜艇", Japan), // JapanNavyScoutShip
    (0xD2ECDA2C, "帝国基地车", Japan),  // JapanMCV_Naval
    (0xD48ED838, "雅典娜炮", Allies),   // AlliedAntiStructureVehicle
    (0xD741D327, "恐怖机器人", Soviet), // SovietScoutVehicle
    (0xD81C1012, "火箭天使", Japan),    // JapanAntiVehicleInfantryTech3
    (0xDDACA5DD, "坦克杀手", Japan),    // JapanAntiVehicleInfantry_Ambush
    (0xDDFC28DE, "警犬", Allies),       // AlliedScoutInfantry
    (0xE1E9179B, "盟军工程师", Allies), // AlliedEngineer
    (0xE27A88A0, "帝国采矿车", Japan),  // JapanMiner_Naval
    (0xF0455D99, "船坞核心", Japan),    // JapanNavalYardEgg
    (0xF6DAC2A4, "苏联采矿车", Soviet), // SovietMiner
    (0xFC5E3314, "将军战舰", Japan),    // JapanAntiStructureShip
    (0xFF4A8B60, "矿厂核心", Japan),    // JapanRefineryEgg
    (0xFFA811AE, "基洛夫空艇", Soviet), // SovietBomberAircraft
];

#[cfg(test)]
#[test]
fn unit_ability_targets_agree_with_their_catalog_metadata() {
    use super::allied_abilities;
    use crate::model::{AbilityDispatch, TargetKind};

    for &(template, _, _) in TEMPLATES {
        for ability in allied_abilities::for_unit(template) {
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
