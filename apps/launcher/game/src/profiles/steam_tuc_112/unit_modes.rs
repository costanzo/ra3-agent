//! Unit mode rules from the EA Red Alert 3 Mod SDK and the Steam TUC 1.12 image.

use crate::{
    catalogs::abilities::{has_airborne_form, is_aircraft},
    memory::{read_value, valid_pointer, word},
    model::UnitPose,
};
use std::io;

use super::{
    layout::{FACING, MODULES, TEMPLATE, TEMPLATE_HASH, THING_VTABLE_RVA},
    object_details::MODULE_LIMIT,
};

// Object::SetStatus indexes the bitset at Thing+0x80. The Steam image's
// ObjectStatus and ModelCondition name tables are at RVAs 0x7e1160 and 0x7e02c0.
const OBJECT_STATUS: usize = 0x80;
const DRAWABLE: usize = 0xf4;
const DRAWABLE_THING: usize = 0x138;
const MODEL_CONDITIONS: usize = 0x264;
const TRANSPORT_CONTAIN_VTABLE_RVA: usize = 0x84d7d0;
const PASSENGER_LIST: usize = 0x78;

// Steam TUC 1.12 constructs ExperienceTrackerObject at RVA 0x400761,
// retaining both the Thing and its template (base constructor 0x338570).
const EXPERIENCE_TRACKER: usize = 0x3cc;
const TRACKER_VTABLE_RVA: usize = 0x835354;
const TRACKER_TEMPLATE: usize = 0x04;
const TRACKER_LEVEL: usize = 0x24;
const TRACKER_THING: usize = 0x38;

const NO_ATTACK: usize = 5;
const SPECIAL_ABILITY_ACTIVE: usize = 73;
const SWITCHED_WEAPONS: usize = 84;
const GENERIC_TOGGLE_STATE: usize = 87;
const SHRUNK: usize = 101;
const WEAPON_UPGRADED_02: usize = 129;
const UNPACKING: usize = 162;
const OVER_WATER: usize = 163;
const CONTAINER_OCCUPIED: usize = 164;
pub(super) const OCCUPIED_STATUS_WORD: usize = OBJECT_STATUS + CONTAINER_OCCUPIED / 32 * 4;
pub(super) const OCCUPIED_STATUS_MASK: u32 = 1 << (CONTAINER_OCCUPIED % 32);
const SUBMERGED: usize = 192;
const TRANSFORMATION_TOGGLE_STATE: usize = 195;
const UNDER_RUSH_ATTACK: usize = 205;
const IN_SPIDER_HOLE: usize = 221;
const USER_1: usize = 283;
const DISGUISED: usize = 329;

#[derive(Clone, Copy)]
pub(super) struct ToggleMode {
    pub normal: &'static str,
    pub alternate: &'static str,
    pub power_hash: u32,
}

include!(concat!(env!("OUT_DIR"), "/modes.rs"));

pub(super) fn toggle_active(thing: &[u8]) -> bool {
    has_status(thing, GENERIC_TOGGLE_STATE)
}

pub(super) fn shrunk(thing: &[u8]) -> bool {
    has_status(thing, SHRUNK)
}

pub(super) fn no_attack(thing: &[u8]) -> bool {
    has_status(thing, NO_ATTACK)
}

pub(super) fn over_water(thing: &[u8]) -> bool {
    has_status(thing, OVER_WATER)
}

pub(super) fn submerged(thing: &[u8]) -> bool {
    has_status(thing, SUBMERGED)
}

pub(super) fn pose(template: u32, thing: &[u8], kind_low: Option<u32>) -> UnitPose {
    let angle = f32::from_bits(word(thing, FACING));
    // The Sea-Wing's transformation and the Yari's charge can mask SUBMERGED
    // in the mode label. Preserve the status independently for all three subs.
    let submarine = crate::catalogs::units::SUBMARINES.contains(&template);
    let airborne = if has_airborne_form(template) {
        Some(airborne_form(template, thing))
    } else if template == 0x12E7_D7A4 {
        Some(true) // Burst Drone
    } else {
        // Rocket Angels are both infantry and aircraft.
        kind_low.map(is_aircraft)
    };
    UnitPose {
        facing: angle.is_finite().then_some(angle),
        over_water: over_water(thing),
        submerged: submarine.then(|| submerged(thing)),
        airborne,
    }
}

// WeaponSetUpdate in AlliedBaseDefense, JapanBaseDefense and
// SovietBaseDefenseAdvanced. Occupancy alone cannot identify the upgrade.
pub(super) fn building_mode(hash: u32, thing: &[u8]) -> Option<&'static str> {
    Some(match hash {
        0xEE3E_07BD if has_status(thing, CONTAINER_OCCUPIED) => "载员模式",
        0xEE3E_07BD => "导弹",
        0x89AE_48EA | 0xA459_EF98 => {
            if toggle_active(thing) {
                "防空"
            } else {
                "对地"
            }
        }
        0xFA1F_6466 | 0x9ED0_0335 => {
            if toggle_active(thing) {
                "协助攻击"
            } else {
                "磁暴武器"
            }
        }
        _ => return None,
    })
}

pub(super) fn veterancy(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    address: u32,
    thing: &[u8],
) -> Option<u8> {
    let tracker = word(thing, EXPERIENCE_TRACKER);
    let template = word(thing, TEMPLATE);
    if !valid_pointer(tracker) || !valid_pointer(template) || !valid_pointer(address) {
        return None;
    }
    let vtable = u32::try_from(base.checked_add(TRACKER_VTABLE_RVA)?).ok()?;
    let mut state = [0; TRACKER_THING + 4];
    tracker.checked_add(state.len() as u32 - 1)?;
    read(tracker as usize, &mut state).ok()?;
    if word(&state, 0) != vtable
        || word(&state, TRACKER_TEMPLATE) != template
        || word(&state, TRACKER_THING) != address
    {
        return None;
    }
    // The HUD reads the one-based level (RVA 0x6b752a). Firing FX selection
    // checks level 4 for the heroic variant (0x337a72). Keep missing data unknown.
    match word(&state, TRACKER_LEVEL) {
        level @ 1..=4 => Some((level - 1) as u8),
        _ => None,
    }
}

pub(super) fn unpacking(thing: &[u8]) -> bool {
    has_status(thing, UNPACKING)
}

#[cfg(windows)]
pub(super) const NO_ATTACK_WORD: usize = OBJECT_STATUS + NO_ATTACK / 32 * 4;
#[cfg(windows)]
pub(super) const NO_ATTACK_MASK: u32 = 1 << (NO_ATTACK % 32);
#[cfg(windows)]
pub(super) const TOGGLE_STATUS_WORD: usize = OBJECT_STATUS + GENERIC_TOGGLE_STATE / 32 * 4;
#[cfg(windows)]
pub(super) const TOGGLE_STATUS_MASK: u32 = 1 << (GENERIC_TOGGLE_STATE % 32);
#[cfg(windows)]
pub(super) const SHRUNK_WORD: usize = OBJECT_STATUS + SHRUNK / 32 * 4;
#[cfg(windows)]
pub(super) const SHRUNK_MASK: u32 = 1 << (SHRUNK % 32);

enum ModeFlag {
    Object(usize),
    Model(usize),
}

pub(super) fn read_mode(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    template_hash: u32,
    address: u32,
    thing: &[u8],
) -> Option<&'static str> {
    if let Some(mode) = toggle_mode(template_hash) {
        return Some(if toggle_active(thing) {
            mode.alternate
        } else {
            mode.normal
        });
    }
    use ModeFlag::{Model, Object};
    let toggle = Object(GENERIC_TOGGLE_STATE);
    let transform = Object(TRANSFORMATION_TOGGLE_STATE);
    let water = Object(OVER_WATER);
    let unpack = Object(UNPACKING);
    let (flag, normal, alternate) = match template_hash {
        // Allied units.
        0xD48E_D838 => (toggle, "卫星炮", "护盾开启"),
        0x4AA5_D515 | 0x1791_E072 => (Model(DISGUISED), "常规", "伪装"),
        0xBB06_395A => {
            if !has_status(thing, CONTAINER_OCCUPIED) {
                return Some("导弹");
            }
            // Occupancy is known even when the passenger list is changing.
            let passenger = read_ifv_passenger(read, image_base, address, word(thing, MODULES));
            return Some(passenger.map_or("载员模式", ifv_mode));
        }
        // Soviet units.
        0x19AB_11AF => (toggle, "步枪", "燃烧瓶"),
        0x2C35_8C61 => (toggle, "防空炮", "磁性地雷"),
        0x3E11_865D | 0x911C_7E98 => (toggle, "磁暴武器", "电磁干扰"),
        0x94B3_590B => (Object(SWITCHED_WEAPONS), "主炮", "吸血光束"),
        0x9E45_383C => (toggle, "双联主炮", "磁力鱼叉"),
        0x8213_81DE => (toggle, "单弹头", "集束弹头"),
        0xFFA8_11AE | 0x8D1B_7107 => (toggle, "常规航行", "加力推进"),
        0xF6DA_C2A4 | 0x9517_64B9 => (toggle, "采矿", "反应装甲"),
        0xD741_D327 => (Object(WEAPON_UPGRADED_02), "钻入", "静滞射线"),
        0x8D0A_384A => (Object(SUBMERGED), "水面", "潜航"),
        // Empire units.
        0xC398_6ED4 => (transform, "机甲形态", "战机形态"),
        0x6E8C_5FFF => (transform, "防空形态", "直升机形态"),
        0xB142_DEC6 => (transform, "海翼形态", "天翼形态"),
        0x7D05_49DD | 0xDDAC_A5DD => (Object(IN_SPIDER_HOLE), "等离子炮", "掘地"),
        0xD81C_1012 => (toggle, "火箭", "瘫痪鞭"),
        0x0FB0_2C55 => (Object(WEAPON_UPGRADED_02), "步枪", "武士刀冲锋"),
        0x92CD_E50F | 0xE27A_88A0 => (toggle, "采矿", "武装"),
        0xCEB7_DA1F | 0xBA8E_535F => {
            if has_status(thing, GENERIC_TOGGLE_STATE) {
                return Some("纳米装甲");
            }
            (water, "陆地形态", "水上形态")
        }
        0x5990_8E62 => (Object(UNDER_RUSH_ATTACK), "双眼光束", "冲撞"),
        0xFC5E_3314 => (Model(USER_1), "舰炮", "冲撞"),
        0x20DB_DFCC => (Model(USER_1), "常规", "冲刺"),
        0xCEDA_61FD => {
            if has_status(thing, SPECIAL_ABILITY_ACTIVE) {
                return Some("自爆突袭");
            }
            (Object(SUBMERGED), "水面", "潜航")
        }
        // Amphibious vehicles and units that become structures on deployment.
        0x1C33_1EB6 | 0x4068_B3D7 | 0xAFF6_2E78 | 0xCCBD_2C91 | 0x522B_CB61 => {
            (water, "陆地形态", "水上形态")
        }
        0x28DA_574E | 0x648D_1440 | 0xAF4C_0DA5 | 0x1545_FAC2 | 0x1C2E_F767 | 0xD2EC_DA2C
        | 0xBB68_6AE1 | 0x9271_8B35 | 0x2A19_6E71 | 0x7528_8D70 | 0x1F49_6B6B | 0x2412_FB82
        | 0x57F0_7A3A | 0x5C1C_0F0F | 0x5FC9_3021 | 0x78D3_E32C | 0xA02E_31D3 | 0xC6B3_F8AA
        | 0xF045_5D99 | 0xFF4A_8B60 => (unpack, "移动形态", "部署中"),
        _ => return Some("常规"),
    };
    let active = match flag {
        Object(index) => has_status(thing, index),
        Model(index) => read_model_condition(read, address, word(thing, DRAWABLE), index)?,
    };
    Some(if active { alternate } else { normal })
}

pub(super) fn airborne_form(template: u32, thing: &[u8]) -> bool {
    has_airborne_form(template) && has_status(thing, TRANSFORMATION_TOGGLE_STATE)
}

fn has_status(thing: &[u8], index: usize) -> bool {
    word(thing, OBJECT_STATUS + index / 32 * 4) & (1 << (index % 32)) != 0
}

#[cfg(test)]
#[test]
fn pose_keeps_submersion_independent_of_the_current_form_and_ability() {
    use super::layout::THING_BYTES;
    let mut thing = [0; THING_BYTES];
    let flag = |thing: &mut [u8], index: usize| {
        thing[OBJECT_STATUS + index / 8] |= 1 << (index % 8);
    };
    let mode =
        |template, thing: &[u8]| read_mode(&mut |_, _| unreachable!(), 0, template, 0, thing);
    let akula = pose(0x8D0A_384A, &thing, Some(0));
    assert_eq!(akula.facing, Some(0.));
    assert_eq!(akula.submerged, Some(false));
    assert_eq!(akula.airborne, Some(false));
    flag(&mut thing, OVER_WATER);
    flag(&mut thing, SUBMERGED);
    flag(&mut thing, SPECIAL_ABILITY_ACTIVE);
    thing[FACING..FACING + 4].copy_from_slice(&(-1.5f32).to_le_bytes());
    for (template, label) in [
        (0x8D0A_384A, "潜航"),
        (0xCEDA_61FD, "自爆突袭"),
        (0xB142_DEC6, "海翼形态"),
    ] {
        let current = pose(template, &thing, Some(0));
        assert_eq!(current.facing, Some(-1.5));
        assert!(current.over_water);
        assert_eq!(current.submerged, Some(true));
        assert_eq!(current.airborne, Some(false));
        assert_eq!(mode(template, &thing), Some(label));
    }
    thing[OBJECT_STATUS + SUBMERGED / 8] &= !(1 << (SUBMERGED % 8));
    flag(&mut thing, TRANSFORMATION_TOGGLE_STATE);
    let sky = pose(0xB142_DEC6, &thing, None);
    assert_eq!(sky.submerged, Some(false));
    assert_eq!(sky.airborne, Some(true));
    assert_eq!(mode(0xB142_DEC6, &thing), Some("天翼形态"));
}

#[cfg(test)]
#[test]
fn pose_omits_invalid_angles_and_unavailable_target_classes() {
    let mut thing = [0; super::layout::THING_BYTES];
    for invalid in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        thing[FACING..FACING + 4].copy_from_slice(&invalid.to_le_bytes());
        let tank = pose(0x94B3_590B, &thing, None);
        assert_eq!(tank.facing, None);
        assert_eq!(tank.airborne, None);
        assert_eq!(tank.submerged, None);
    }
    let angel = pose(0xD81C_1012, &thing, Some((1 << 10) | (1 << 14)));
    assert_eq!(angel.airborne, Some(true));
    assert_eq!(pose(0x12E7_D7A4, &thing, None).airborne, Some(true));
}

#[cfg(test)]
#[test]
fn veterancy_requires_a_matching_tracker_and_a_known_level() {
    use super::layout::THING_BYTES;
    const BASE: usize = 0x400000;
    const OBJECT: u32 = 0x580000;
    const TEMPLATE_PTR: u32 = 0x610000;
    const TRACKER: u32 = 0x770000;
    let mut thing = [0; THING_BYTES];
    thing[TEMPLATE..TEMPLATE + 4].copy_from_slice(&TEMPLATE_PTR.to_le_bytes());
    assert_eq!(
        veterancy(&mut |_, _| unreachable!(), BASE, OBJECT, &thing),
        None
    );
    thing[0x3cc..0x3d0].copy_from_slice(&TRACKER.to_le_bytes());
    let mut state = [0; 0x3c];
    state[..4].copy_from_slice(&0xc35354u32.to_le_bytes());
    state[4..8].copy_from_slice(&TEMPLATE_PTR.to_le_bytes());
    state[0x38..].copy_from_slice(&OBJECT.to_le_bytes());
    let sample = |state: &[u8]| {
        veterancy(
            &mut |ptr, bytes| {
                assert_eq!(ptr, TRACKER as usize);
                bytes.copy_from_slice(state);
                Ok(())
            },
            BASE,
            OBJECT,
            &thing,
        )
    };
    for (level, stars) in [
        (0u32, None),
        (1, Some(0)),
        (2, Some(1)),
        (3, Some(2)),
        (4, Some(3)),
        (5, None),
    ] {
        state[0x24..0x28].copy_from_slice(&level.to_le_bytes());
        assert_eq!(sample(&state), stars);
    }
    state[0x24..0x28].copy_from_slice(&4u32.to_le_bytes());
    for offset in [0, 4, 0x38] {
        let mut mismatched = state;
        mismatched[offset] ^= 4;
        assert_eq!(sample(&mismatched), None);
    }
    assert_eq!(
        veterancy(
            &mut |_, _| Err(io::ErrorKind::UnexpectedEof.into()),
            BASE,
            OBJECT,
            &thing
        ),
        None
    );
}

#[cfg(test)]
#[test]
fn deployment_stops_being_available_once_unpacking_starts() {
    use super::{capabilities::available_abilities, layout::THING_BYTES};
    for template in [
        0x57F0_7A3A,
        0xAF4C_0DA5,
        0xD2EC_DA2C,
        0x9271_8B35,
        0x2A19_6E71,
    ] {
        let mut thing = [0; THING_BYTES];
        assert!(
            available_abilities(template, &thing)
                .iter()
                .any(|a| a.id == "deploy")
        );
        thing[OBJECT_STATUS + UNPACKING / 8] |= 1 << (UNPACKING % 8);
        assert_eq!(
            read_mode(&mut |_, _| unreachable!(), 0, template, 0, &thing),
            Some("部署中")
        );
        assert!(available_abilities(template, &thing).is_empty());
        assert!(!available_abilities(0x3C82_B910, &thing).is_empty());
    }
}

fn read_model_condition(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    thing: u32,
    drawable: u32,
    index: usize,
) -> Option<bool> {
    if !valid_pointer(drawable)
        || read_value(read, drawable as usize, DRAWABLE_THING).ok()? != thing
    {
        return None;
    }
    let conditions = read_value(read, drawable as usize, MODEL_CONDITIONS + index / 32 * 4).ok()?;
    Some(conditions & (1 << (index % 32)) != 0)
}

fn read_ifv_passenger(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    vehicle: u32,
    modules: u32,
) -> Option<u32> {
    if !valid_pointer(modules) {
        return None;
    }
    let contain_vtable =
        u32::try_from(image_base.checked_add(TRANSPORT_CONTAIN_VTABLE_RVA)?).ok()?;
    let thing_vtable = u32::try_from(image_base.checked_add(THING_VTABLE_RVA)?).ok()?;
    for index in 0..MODULE_LIMIT {
        let module = read_value(read, modules as usize, index * 4).ok()?;
        if !valid_pointer(module) {
            return None;
        }
        if read_value(read, module as usize, 0).ok()? != contain_vtable {
            continue;
        }

        // TransportContain inherits OpenContain's circular passenger list.
        // The IFV has one seat, so both links must point to the same entry.
        let sentinel = module.checked_add(PASSENGER_LIST as u32)?;
        let mut links = [0; 8];
        read(sentinel as usize, &mut links).ok()?;
        let first = word(&links, 0);
        if first == sentinel || first != word(&links, 4) || !valid_pointer(first) {
            return None;
        }
        let mut entry = [0; 12];
        read(first as usize, &mut entry).ok()?;
        let passenger = word(&entry, 8);
        if word(&entry, 0) != sentinel
            || word(&entry, 4) != sentinel
            || passenger == vehicle
            || !valid_pointer(passenger)
        {
            return None;
        }
        let mut header = [0; 8];
        read(passenger as usize, &mut header).ok()?;
        let template = word(&header, TEMPLATE);
        if word(&header, 0) != thing_vtable || !valid_pointer(template) {
            return None;
        }
        return read_value(read, template as usize, TEMPLATE_HASH as usize).ok();
    }
    None
}

fn ifv_mode(passenger: u32) -> &'static str {
    match passenger {
        0x139C_BC97 => "霰弹枪",
        0x9C5D_3BB8 => "反装甲导弹",
        0x2C35_8C61 => "高射炮",
        0x19AB_11AF => "动员兵机枪",
        0x0FB0_2C55 => "帝国武士机枪",
        0x7D05_49DD | 0xDDAC_A5DD => "等离子炮",
        0x3E11_865D => "磁暴武器",
        0xE1E9_179B | 0xA08A_ABD3 | 0x20DB_DFCC => "维修",
        0xDDFC_28DE | 0x3302_6FA1 => "声波",
        0x4AA5_D515 => "金枪",
        0x53E0_EB12 => "双枪",
        0x174F_874F => "狙击",
        0x6586_A5A0 => "心灵攻击",
        0xA768_E216 => "手里剑",
        _ => "载员模式",
    }
}
