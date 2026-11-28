//! Locate the local player's Money record and read its signed balance.

use std::io;

#[cfg(windows)]
const MONEY_TYPE: &[u8] = b".?AVMoney@@\0";
// A documented field on the retail Player object bounds the probe to that object.
const PLAYER_PREFIX: usize = 0x1260;
const MONEY_RECORD_BYTES: usize = 0x10;
const BALANCE: usize = 0x04;
const OWNER: usize = 0x0c;

pub fn read_balance(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    vtables: &[u32],
    player: usize,
    player_id: u32,
) -> Option<i32> {
    if vtables.is_empty() {
        return None;
    }
    let mut bytes = [0; PLAYER_PREFIX];
    read(player, &mut bytes).ok()?;

    let mut amounts = bytes
        .windows(MONEY_RECORD_BYTES)
        .step_by(4)
        .filter_map(|record| {
            let vtable =
                u32::try_from((word(record, 0)? as usize).checked_sub(image_base)?).ok()?;
            if !vtables.contains(&vtable) || word(record, OWNER)? != player_id {
                return None;
            }
            Some(read_i32(record, BALANCE)?)
        });
    let amount = amounts.next()?;
    amounts.next().is_none().then_some(amount)
}

/// Find x86 MSVC Money vtables in the hash-matched image. The names and RTTI
/// links are taken from the actual game file, rather than a guessed Player offset.
#[cfg(windows)]
pub fn find_vtables(image: &[u8], pe_offset: usize, optional_size: usize) -> Vec<u32> {
    let Some(sections) = sections(image, pe_offset, optional_size) else {
        return Vec::new();
    };
    let Some(image_base) = word(image, pe_offset + 24 + 28) else {
        return Vec::new();
    };

    let mut descriptors = Vec::new();
    for section in sections.iter().filter(|section| !section.executable) {
        for (offset, name) in section.bytes.windows(MONEY_TYPE.len()).enumerate() {
            if name == MONEY_TYPE
                && let Some(rva) = offset
                    .checked_sub(8)
                    .and_then(|offset| section.rva_at(offset))
                && let Some(va) = image_base.checked_add(rva)
            {
                descriptors.push(va);
            }
        }
    }
    if descriptors.is_empty() {
        return Vec::new();
    }

    let mut locators = Vec::new();
    for section in sections.iter().filter(|section| !section.executable) {
        for (index, locator) in section.bytes.windows(20).step_by(4).enumerate() {
            if locator[..12] == [0; 12]
                && word(locator, 12).is_some_and(|va| descriptors.contains(&va))
                && let Some(va) = section
                    .rva_at(index * 4)
                    .and_then(|rva| image_base.checked_add(rva))
            {
                locators.push(va);
            }
        }
    }
    if locators.is_empty() {
        return Vec::new();
    }

    let mut tables = Vec::new();
    for section in sections.iter().filter(|section| !section.executable) {
        for (index, entry) in section.bytes.windows(8).step_by(4).enumerate() {
            if word(entry, 0).is_some_and(|address| locators.contains(&address))
                && let Some(function) = word(entry, 4).and_then(|va| va.checked_sub(image_base))
                && sections
                    .iter()
                    .any(|code| code.executable && code.contains(function))
                && let Some(table) = section.rva_at(index * 4 + 4)
            {
                tables.push(table);
            }
        }
    }
    tables
}

#[cfg(windows)]
struct Section<'a> {
    rva: u32,
    bytes: &'a [u8],
    executable: bool,
}

#[cfg(windows)]
impl Section<'_> {
    fn rva_at(&self, offset: usize) -> Option<u32> {
        self.rva.checked_add(u32::try_from(offset).ok()?)
    }

    fn contains(&self, rva: u32) -> bool {
        rva.checked_sub(self.rva)
            .is_some_and(|offset| (offset as usize) < self.bytes.len())
    }
}

#[cfg(windows)]
fn sections(image: &[u8], pe_offset: usize, optional_size: usize) -> Option<Vec<Section<'_>>> {
    let section_count =
        u16::from_le_bytes(image.get(pe_offset + 6..pe_offset + 8)?.try_into().ok()?);
    let start = pe_offset + 24 + optional_size;
    let headers = image.get(start..start + usize::from(section_count) * 40)?;
    headers
        .chunks_exact(40)
        .map(|header| {
            let start = word(header, 20)? as usize;
            let end = start.checked_add(word(header, 16)? as usize)?;
            Some(Section {
                rva: word(header, 12)?,
                bytes: image.get(start..end)?,
                executable: word(header, 36)? & 0x2000_0000 != 0,
            })
        })
        .collect()
}

fn word(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn read_i32(bytes: &[u8], offset: usize) -> Option<i32> {
    Some(i32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}
