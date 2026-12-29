//! Object layout for the verified Steam TUC 1.12 image.

pub(super) const THING_VTABLE_RVA: usize = 0x854bb0;
// GameLogic stores the head and tail of the active doubly linked Thing list.
pub(super) const THING_LIST: usize = 0xb4;
pub(super) const TEMPLATE: usize = 0x04;
pub(super) const TEMPLATE_HASH: u32 = 0x08;
pub(super) const POSITION: usize = 0x38;
// The object's angle used by position abilities and default placement.
pub(super) const FACING: usize = 0x44;
pub(super) const NEXT: usize = 0x7c;
pub(super) const OBJECT_ID: usize = 0xdc;
pub(super) const PREVIOUS: usize = 0xe0;
pub(super) const MODULES: usize = 0x310;
pub(super) const BODY: usize = 0x33c;
pub(super) const OWNER: usize = 0x418;
pub(super) const CONTAINER_ID: usize = 0x3ec;
pub(super) const GARRISON_WORD: usize = 0x84;
pub(super) const GARRISON_MASK: u32 = 1 << 29;
pub(super) const THING_BYTES: usize = OWNER + 4;
pub(super) const MAX_THINGS: usize = 40_000;
pub(super) const MAX_ROWS: usize = 100;
