//! Playable structures. Template hashes follow the same SAGE IDs as the unit catalog.

pub const ALLIED_REFINERY: u32 = 0x8ECE261C;

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub(super) struct BuildingDefinition<'a> {
    pub name: &'a str,
    pub neutral: bool,
    pub products: Vec<crate::model::ProductionOption>,
}

pub(crate) fn canonical_id(id: u32) -> u32 {
    super::catalog().variants.get(&id).copied().unwrap_or(id)
}

#[cfg(any(windows, test))]
pub(crate) fn map_name(id: u32) -> Option<&'static str> {
    let building = super::catalog().buildings.get(&canonical_id(id))?;
    building.neutral.then_some(building.name)
}

pub(crate) fn name(id: u32) -> Option<&'static str> {
    Some(super::catalog().buildings.get(&canonical_id(id))?.name)
}
