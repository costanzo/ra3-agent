//! Read the local player's displayed credits from the Steam TUC 1.12 resource list.

use std::io;

// The Steam HUD reads the first resource and adds the values at 0x04 and 0x14.
const RESOURCE_RANGE: usize = 0xe4;
const MONEY_VTABLE_RVA: u32 = 0x862880;
const BALANCE: usize = 0x04;
const OWNER: usize = 0x0c;
const ADDITIONAL_BALANCE: usize = 0x14;

pub fn read_balance(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    player: usize,
    player_id: u32,
) -> Option<i32> {
    let mut range = [0; 8];
    read(player.checked_add(RESOURCE_RANGE)?, &mut range).ok()?;
    let first = word(&range, 0);
    let end = word(&range, 4);
    if first < 0x10000 || !first.is_multiple_of(4) || end <= first || !end.is_multiple_of(4) {
        return None;
    }

    let mut entry = [0; 4];
    read(first as usize, &mut entry).ok()?;
    let resource = word(&entry, 0);
    if resource < 0x10000 {
        return None;
    }

    let mut money = [0; ADDITIONAL_BALANCE + 4];
    read(resource as usize, &mut money).ok()?;
    let vtable = u32::try_from(image_base)
        .ok()?
        .checked_add(MONEY_VTABLE_RVA)?;
    if word(&money, 0) != vtable || word(&money, OWNER) != player_id {
        return None;
    }
    (word(&money, BALANCE) as i32).checked_add(word(&money, ADDITIONAL_BALANCE) as i32)
}

fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_hud_balance_only_from_the_local_players_money_record() {
        const IMAGE: usize = 0x400000;
        const PLAYER: usize = 0x100000;
        const FIRST: u32 = 0x200000;
        const MONEY: u32 = 0x300000;
        let read = |owner: u32, end: u32, vtable: u32| {
            read_balance(
                &mut |address, target| {
                    let words: &[u32] = if address == PLAYER + RESOURCE_RANGE {
                        &[FIRST, end]
                    } else if address == FIRST as usize {
                        &[MONEY]
                    } else if address == MONEY as usize {
                        &[vtable, 7_500, 999_999, owner, 0, 100]
                    } else {
                        return Err(io::Error::other("unreadable fixture address"));
                    };
                    for (word, bytes) in words.iter().zip(target.chunks_exact_mut(4)) {
                        bytes.copy_from_slice(&word.to_le_bytes());
                    }
                    Ok(())
                },
                IMAGE,
                PLAYER,
                2,
            )
        };
        let vtable = IMAGE as u32 + MONEY_VTABLE_RVA;
        assert_eq!(read(2, FIRST + 4, vtable), Some(7_600));
        assert_eq!(read(1, FIRST + 4, vtable), None);
        assert_eq!(read(2, FIRST + 4, vtable + 4), None);
        assert_eq!(read(2, FIRST, vtable), None);
    }
}
