//! Playable structures. Template hashes follow the same SAGE IDs as the unit catalog.

pub const ALLIED_REFINERY: u32 = 0x8ECE261C;

/// Variants share a producer and prerequisites. Keep the original hash in observations.
pub(crate) fn canonical_id(hash: u32) -> u32 {
    match hash {
        0xDD99FE7E => 0xA3E28BBE,
        0x3C2F364B | 0xECFE8555 => 0x61A093F6,
        0x15FB0A56 | 0x261BE7D9 => 0x89B86E3D,
        0x9841C73C | 0xD2F9ED39 => 0x509BD329,
        0xB8C56CA3 | 0xD28A8AB1 | 0x301A7EAE => ALLIED_REFINERY,
        0x3DC8001A | 0x5B66BA3F | 0x3C9FFD45 => 0x8209C058,
        0x9D00C8D4 | 0x02463532 | 0xE4826FE8 => 0x5B3008B7,
        0x1556764C | 0x481671E5 | 0xB784A041 => 0x7848F598,
        0x57EF6ACD | 0xE25C964C | 0xB280F34F => 0xD41C8C0E,
        0xC762192A => 0xCA9257EB,
        0x09435832 => 0x296799CF,
        0x95D63EC0 | 0x8B74D99F => 0xC16FF13F,
        0xF0BEBD86 => 0xCF8D9F20,
        0x700FC09A | 0x15743D37 => 0x524BBD01,
        0xC8AA2152 | 0xC1F60C86 | 0xE8B04E87 => 0x80D4EA1E,
        0xA6449D0A | 0x1FA7A15A => 0xC45AAEAB,
        0x351C460D | 0x236185A4 => 0xD50C222E,
        0x9B621A7B | 0x40AE3B3C | 0xAF057FC8 => 0xD25BB962,
        0x75DDD9D1 | 0x047BE6CA => 0x6E1ABB35,
        0xB31C574F | 0x3A752092 => 0xA01D437D,
        0x2649F2A0 | 0xE4148EFE | 0x45753539 => 0xB7377639,
        0x9ED00335 => 0xFA1F6466,
        0x0895CAE6 => 0xA82CF003,
        0x4580C4BD => 0x356FA3A9,
        0xD25BEE6C => 0x5D02B20C,
        0x144D8BAC => 0xA689B39A,
        0x614B7C5D => 0xD20CC8DE,
        0xA459EF98 => 0x89AE48EA,
        0xBF93CE00 => 0xF8C50039,
        _ => hash,
    }
}

pub(crate) fn map_name(hash: u32) -> Option<&'static str> {
    Some(match canonical_id(hash) {
        0xE9C38722 => "机场",
        0xA53FE0B2 => "防御碉堡",
        0x3B1CD6DC => "车库",
        0x7E129BB4 => "医院",
        0xAE378830 => "前线哨塔",
        0xA3E28BBE => "钻油塔",
        0xA6341918 => "造船厂",
        0xFE293C2D => "训练学院",
        _ => return None,
    })
}

pub(crate) fn name(hash: u32) -> Option<&'static str> {
    Some(match canonical_id(hash) {
        // Allied construction, production, technology and defenses.
        0x61A093F6 => "盟军建造场",
        0x89B86E3D => "盟军发电厂",
        0x509BD329 => "新兵训练营",
        ALLIED_REFINERY => "盟军矿石精炼厂",
        0x8209C058 => "装甲工厂",
        0x5B3008B7 => "空军基地",
        0x7848F598 => "盟军船坞",
        0xD41C8C0E => "信息中心",
        0xCA9257EB => "科技中心",
        0x0C3040FF => "指挥哨站",
        0xEE3E07BD => "多功能炮塔",
        0x69B62705 => "光谱塔",
        0xFD87E82A => "超时空传送仪",
        0x95D6E965 => "质子撞击炮",
        0x296799CF => "盟军围墙",
        // Soviet construction, production, technology and defenses.
        0xC16FF13F => "苏联建造场",
        0xCF8D9F20 => "反应炉",
        0x524BBD01 => "超级反应炉",
        0x80D4EA1E => "苏联兵营",
        0xC45AAEAB => "苏联矿石精炼厂",
        0xD50C222E => "战争工厂",
        0xD25BB962 => "苏联机场",
        0x6E1ABB35 => "苏联造船厂",
        0xA01D437D => "起重机",
        0xB7377639 => "作战实验室",
        0x09442731 => "苏联前哨",
        0xE980BF64 => "战斗碉堡",
        0x1769BE29 => "防空炮",
        0x4DF5F9C1 => "哨戒炮",
        0xFA1F6466 => "磁暴线圈",
        0xD20552E1 => "铁幕装置",
        0x856C9DD6 => "真空内爆弹",
        0xA82CF003 => "苏联围墙",
        // Empire structures. Mobile cores remain in the unit catalog.
        0x356FA3A9 => "帝国建造场",
        0x309480DD => "瞬息发电机",
        0x5D02B20C => "帝国矿石精炼厂",
        0x04F32965 => "瞬息道场",
        0xA689B39A => "机甲工厂",
        0x263DA9AF => "帝国船坞",
        0xD20CC8DE => "纳米科技主机",
        0x89AE48EA => "防卫者 VX",
        0x2D795EEA => "波能塔",
        0xD6D22475 => "纳米虫群巢穴",
        0x1AFC9A6E => "超能波毁灭装置",
        0xF8C50039 => "帝国围墙",
        _ => return map_name(hash),
    })
}
