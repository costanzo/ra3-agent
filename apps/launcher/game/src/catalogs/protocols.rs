//! Original Steam 1.12 PlayerTech entries with a purchase button in a faction's protocol tree.

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
#[derive(Clone, Copy)]
pub(crate) struct ProtocolDefinition<'a> {
    pub name: &'a str,
    pub active: bool,
    pub family: u8,
    pub rank: u8,
}

#[cfg(any(windows, test))]
pub(crate) fn definition(id: u32) -> Option<ProtocolDefinition<'static>> {
    super::catalog().protocols.get(&id).copied()
}

// Only the explicitly supported Steam 1.12 choices may enter the player command stream.
#[cfg(any(windows, test))]
pub(crate) fn allied_opening() -> &'static [u32] {
    &super::catalog().opening
}
