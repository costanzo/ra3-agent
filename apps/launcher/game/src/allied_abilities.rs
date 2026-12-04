//! Playable Allied unit commands from the RA3 Mod SDK command sets.
//! IDs of special powers are the SAGE hashes of their lowercase asset names.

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
    pub(super) dispatch: Dispatch,
}

#[derive(Clone, Copy, Debug)]
pub(super) enum Dispatch {
    Power { hash: u32, target_type: u32 },
    Unload,
}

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

const UNLOAD: Ability = Ability {
    id: "unload",
    label: "卸载乘员",
    target: TargetKind::None,
    dispatch: Dispatch::Unload,
};

pub(super) fn for_unit(hash: u32) -> &'static [Ability] {
    use TargetKind::{EnemyVehicle, Infantry, None, Position};
    match hash {
        0xDDFC_28DE => const { &[power("bark", "眩晕吠叫", None, 0xC86E_F9D8, 4)] }, // Attack Dog
        0x53E0_EB12 => const { &[power("time_belt", "时间腰带", None, 0x6602_622C, 4)] }, // Tanya
        0x4AA5_D515 => {
            const {
                &[
                    power("bribe", "贿赂", None, 0x4EA0_4D20, 4),
                    power("disguise", "伪装", Infantry, 0xC089_396F, 2),
                ]
            }
        }
        0xBB06_395A | 0x1C33_1EB6 | 0x4068_B3D7 => &[UNLOAD], // IFV and Riptide (both forms)
        0xD48E_D838 => const { &[power("shield", "启动护盾", None, 0x5197_7DD6, 4)] }, // Athena
        0x28DA_574E | 0x648D_1440 => {
            const { &[power("deploy", "部署建造场", Position, 0xCD75_4906, 1)] }
        }
        0x2A19_6E71 | 0x7528_8D70 => {
            const { &[power("deploy", "部署前哨站", Position, 0xCD75_4906, 1)] }
        }
        0x3C82_B910 | 0xB74F_8348 => const { &[power("return", "返回机场", None, 0x7A15_0B97, 4)] },
        0x83D5_A86B => const { &[power("paradrop", "空投乘员", None, 0xEA58_F67B, 4)] },
        0x509D_5101 => {
            const {
                &[power(
                    "shrink_ray",
                    "缩小光线",
                    EnemyVehicle,
                    0xFCF9_F1FD,
                    2,
                )]
            }
        }
        0x8ACA_3F75 => const { &[power("jump", "跳跃", Position, 0x1AD3_B5D2, 0)] },
        0x0970_5D80 => {
            const {
                &[power(
                    "blackout_missile",
                    "电磁脉冲导弹",
                    Position,
                    0x10B2_3B1D,
                    3,
                )]
            }
        }
        _ => &[],
    }
}

pub(super) fn target_unit_kind(kind_low: u32, kind_vehicle: u32) -> Option<TargetUnitKind> {
    // KindOf indexes for INFANTRY, AIRCRAFT, HUGE_VEHICLE and VEHICLE.
    if kind_low & (1 << 10) != 0 {
        return Some(TargetUnitKind::Infantry);
    }
    let is_vehicle = kind_low & (1 << 15) != 0 || kind_vehicle & (1 << (204 % 32)) != 0;
    (is_vehicle && kind_low & (1 << 14) == 0).then_some(TargetUnitKind::Vehicle)
}
