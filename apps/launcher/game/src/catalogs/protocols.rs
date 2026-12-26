//! Original Steam 1.12 PlayerTech entries with a purchase button in a faction's protocol tree.

// Steam 1.12 Allied opening purchases. Each costs one point with no prerequisite.
// Only these explicitly supported choices may enter the player command stream.
pub(crate) const ALLIED_OPENING: [u32; 3] = [
    0xDD6C4C5B, // 先进航空学
    0x3911B2A0, // 高科技
    0x0A255943, // 侦察扫描
];

#[derive(Clone, Copy)]
pub(crate) struct ProtocolDefinition {
    pub name: &'static str,
    pub active: bool,
    pub family: u8,
    pub rank: u8,
}

pub(crate) fn definition(hash: u32) -> Option<ProtocolDefinition> {
    let (name, active, family, rank) = match hash {
        0xDD6C4C5B => ("先进航空学", false, 0, 0),
        0xC1AA9F15 => ("超时空裂隙", true, 1, 1),
        0xADB8916A => ("超时空裂口", true, 1, 2),
        0x31999CFD => ("超时空裂缝", true, 1, 3),
        0x4912E5F3 => ("超时空变换", true, 0, 0),
        0x9A4DA87F => ("冰冻射击", true, 2, 1),
        0x9F834B9B => ("冰冻轰击", true, 2, 2),
        0x85ED35A2 => ("冰冻暴击", true, 2, 3),
        0x3911B2A0 => ("高科技", false, 0, 0),
        0x71B847DE => ("精准攻击", true, 0, 0),
        0x0A255943 => ("侦察扫描", true, 0, 0),
        0xF99CAD9D => ("时空炸弹", true, 3, 1),
        0x37233A54 => ("高级时空炸弹", true, 3, 2),
        0xBC51CA49 => ("超级时空炸弹", true, 3, 3),
        0x19E58EA3 => ("自由贸易", false, 0, 0),
        0xD40D5B6A => ("先进火箭匣", false, 0, 0),
        0x7E7D02D1 => ("惊骇伏击", true, 0, 0),
        0x9F4538FE => ("气球炸弹", true, 4, 1),
        0x105CD263 => ("气球炸弹爆炸", true, 4, 2),
        0xBE7F685D => ("气球炸弹火力攻击", true, 4, 3),
        0x37183B56 => ("天皇之怒", true, 5, 1),
        0xA3E51558 => ("天皇复仇", true, 5, 2),
        0xB49139E0 => ("天皇惩罚", true, 5, 3),
        0xFBE46678 => ("光荣自爆", false, 0, 0),
        0x31201046 => ("决胜中队", true, 6, 1),
        0x4EA3BB59 => ("决胜中队 X", true, 6, 2),
        0xC21217EF => ("决胜中队欧米茄", true, 6, 3),
        0x92ED4E4B => ("强化舰队", false, 0, 0),
        0xC48071DD => ("单点防御无人载具", true, 0, 0),
        0xF628B1AA => ("机械化组装", false, 0, 0),
        0xEBCC84BF => ("大量生产", false, 0, 0),
        0x9584D47B => ("重机蹂躏", false, 0, 0),
        0x5CD95964 => ("毁灭空袭", true, 7, 1),
        0x473D95E9 => ("毁灭双重空袭", true, 7, 2),
        0x48DF61AA => ("毁灭三角空袭", true, 7, 3),
        0xDAB43816 => ("毒质腐蚀", true, 0, 0),
        0x02569A51 => ("磁力卫星", true, 8, 1),
        0x0507CBF7 => ("超级磁力卫星", true, 8, 2),
        0xD775BE5A => ("超磁力卫星", true, 8, 3),
        0x33354AD3 => ("超凡磁力", true, 0, 0),
        0x3A7E2F69 => ("轨道坠落", true, 9, 1),
        0x084AAD6A => ("轨道抛掷", true, 9, 2),
        0x0B8D24B4 => ("轨道垃圾雨", true, 9, 3),
        0x6D04D022 => ("现金奖励", true, 0, 0),
        0x0AA8A772 => ("恐怖机器人袭击", false, 0, 0),
        _ => return None,
    };
    Some(ProtocolDefinition {
        name,
        active,
        family,
        rank,
    })
}
