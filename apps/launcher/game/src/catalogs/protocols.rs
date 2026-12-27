//! Original Steam 1.12 PlayerTech entries with a purchase button in a faction's protocol tree.

// Steam 1.12 Allied opening purchases. Each costs one point with no prerequisite.
// Only these explicitly supported choices may enter the player command stream.
#[derive(Clone, Copy)]
pub(crate) struct ProtocolDefinition {
    pub name: &'static str,
    pub active: bool,
    pub family: u8,
    pub rank: u8,
}

include!(concat!(env!("OUT_DIR"), "/protocols.rs"));
