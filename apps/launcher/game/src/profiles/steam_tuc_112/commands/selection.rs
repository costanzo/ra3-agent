//! Movement and ordinary attacks operate on the player's selected group.
//! Snapshot only IDs. At dispatch the game thread rechecks the group and
//! each ID before queuing selection, order and restoration together.
use super::protocol::{ATTACK, FORMATION, MOVE, ROUTE};
use crate::{
    memory::{checked_address, read_value, valid_pointer, word},
    model::InputError,
};
use std::io;

pub(super) const SELECTED_GROUP: usize = 0x1238;
pub(super) const IDS_START: usize = 8;
pub(super) const IDS_END: usize = 12;
// The game's message argument count is a byte, including the two flags.
pub(super) const MAX_SELECTED: usize = u8::MAX as usize - 2;

pub(super) fn capture(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    player: usize,
    action: u32,
) -> Result<Vec<u32>, InputError> {
    if !matches!(action, MOVE | ATTACK | FORMATION | ROUTE) {
        return Ok(Vec::new());
    }
    let group = read_value(read, player, SELECTED_GROUP).map_err(|_| InputError::InputBusy)?;
    if group == 0 {
        return Ok(vec![0, 0, 0]);
    }
    if !valid_pointer(group) {
        return Err(InputError::CommandUnavailable);
    }
    let mut bounds = [0; 8];
    let address =
        checked_address(group as usize, IDS_START).map_err(|_| InputError::CommandUnavailable)?;
    read(address, &mut bounds).map_err(|_| InputError::InputBusy)?;
    let (start, end) = (word(&bounds, 0), word(&bounds, 4));
    let size = end.checked_sub(start).ok_or(InputError::InputBusy)? as usize;
    if !size.is_multiple_of(4) || size / 4 > MAX_SELECTED || (size != 0 && !valid_pointer(start)) {
        return Err(InputError::CommandUnavailable);
    }
    let mut result = vec![group, start, (size / 4) as u32];
    if size != 0 {
        let mut bytes = vec![0; size];
        read(start as usize, &mut bytes).map_err(|_| InputError::InputBusy)?;
        for i in (0..size).step_by(4) {
            let id = word(&bytes, i);
            if matches!(id, 0 | u32::MAX) {
                return Err(InputError::InputBusy);
            }
            result.push(id);
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_original_order_and_rejects_partial_or_oversized_lists() {
        let mut data = vec![0; 0x22000];
        let read = |data: &[u8], action| {
            capture(
                &mut |at, buf| {
                    buf.copy_from_slice(&data[at..at + buf.len()]);
                    Ok(())
                },
                0,
                action,
            )
        };
        assert_eq!(read(&data, MOVE).unwrap(), [0, 0, 0]);
        data[SELECTED_GROUP..SELECTED_GROUP + 4].copy_from_slice(&0x10000u32.to_le_bytes());
        data[0x10008..0x1000c].copy_from_slice(&0x20000u32.to_le_bytes());
        data[0x20000..0x20008].copy_from_slice(&[42, 0, 0, 0, 17, 0, 0, 0]);
        for end in [0x1ffffu32, 0x20003, 0x2000c, 0x203f8] {
            data[0x1000c..0x10010].copy_from_slice(&end.to_le_bytes());
            assert!(read(&data, MOVE).is_err());
        }
        data[0x1000c..0x10010].copy_from_slice(&0x20008u32.to_le_bytes());
        assert_eq!(read(&data, ATTACK).unwrap(), [0x10000, 0x20000, 2, 42, 17]);
        assert!(
            capture(&mut |_, _| panic!(), 0, super::super::protocol::UNLOAD)
                .unwrap()
                .is_empty()
        );
    }
}
