//! Local-player Thing objects from the verified retail 1.12 image.

use std::io;

use memchr::memmem::Finder;

use super::unit_catalog;

// Retail layout documented in Ra3-Copilot's battlefield reader.
const THING_VTABLE_RVA: usize = 0x84db60;
const TEMPLATE: usize = 0x04;
const TEMPLATE_HASH: usize = 0x08;
const POSITION: usize = 0x38;
const OWNER: usize = 0x418;
const THING_BYTES: usize = OWNER + 4;
const MAX_ROWS: usize = 100;

#[derive(Debug, Default)]
pub struct UnitSnapshot {
    pub unit_count: u32,
    pub units: Vec<Unit>,
}

#[derive(Debug)]
pub struct Unit {
    pub template_hash: u32,
    pub name: &'static str,
    pub position: [f32; 3],
}

pub(super) struct UnitScan {
    owner: u32,
    vtable: [u8; 4],
    saw_thing: bool,
    sample: UnitSnapshot,
}

impl UnitScan {
    pub fn new(image_base: usize, owner: usize) -> io::Result<Self> {
        let vtable = image_base
            .checked_add(THING_VTABLE_RVA)
            .and_then(|address| u32::try_from(address).ok())
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidData, "invalid Thing vtable address")
            })?;
        Ok(Self {
            owner: owner as u32,
            vtable: vtable.to_le_bytes(),
            saw_thing: false,
            sample: UnitSnapshot::default(),
        })
    }

    pub fn scan_chunk(
        &mut self,
        base: usize,
        bytes: &[u8],
        mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    ) -> io::Result<()> {
        let vtable = self.vtable;
        let finder = Finder::new(&vtable);
        let mut offset = 0;
        while let Some(relative) = finder.find(&bytes[offset..]) {
            let start = offset + relative;
            let address = base + start;
            if !address.is_multiple_of(4) {
                offset = start + 1;
                continue;
            }
            offset = start + 4;
            let mut boundary = [0; THING_BYTES];
            let thing = match bytes.get(start..start + THING_BYTES) {
                Some(thing) => thing,
                None => {
                    // A vtable byte pattern alone can occur at the end of a readable region.
                    if read(address, &mut boundary).is_err() || boundary[..4] != vtable {
                        continue;
                    }
                    &boundary
                }
            };
            let owner = word(thing, OWNER);
            let template = word(thing, TEMPLATE);
            if !(0x10000..=u32::MAX - TEMPLATE_HASH as u32 - 3).contains(&template)
                || (owner != 0 && owner < 0x10000)
            {
                continue;
            }
            self.saw_thing = true;
            if owner != self.owner {
                continue;
            }

            let mut hash = [0; 4];
            read(template as usize + TEMPLATE_HASH, &mut hash)?;
            let template_hash = u32::from_le_bytes(hash);
            let Some(name) = unit_catalog::name(template_hash) else {
                continue;
            };
            self.sample.unit_count += 1;
            if self.sample.units.len() < MAX_ROWS {
                let position = [POSITION, POSITION + 4, POSITION + 8]
                    .map(|offset| f32::from_bits(word(thing, offset)));
                if position.iter().all(|value| value.is_finite()) {
                    self.sample.units.push(Unit {
                        template_hash,
                        name,
                        position,
                    });
                }
            }
        }
        Ok(())
    }

    pub fn finish(self) -> io::Result<UnitSnapshot> {
        if !self.saw_thing {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "no recognizable Thing objects in the game heap",
            ));
        }
        Ok(self.sample)
    }
}

fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    const IMAGE: usize = 0x400000;
    const BASE: usize = 0x100000;
    const LOCAL: u32 = 0x200000;
    const OTHER: u32 = 0x300000;
    const PEACEKEEPER: u32 = 0x139CBC97;
    const BARRACKS: u32 = 0x509BD329;
    const UNIT_TEMPLATE: u32 = 0x400000;
    const BUILDING_TEMPLATE: u32 = 0x500000;

    fn thing(owner: u32, template: u32, x: f32) -> [u8; THING_BYTES] {
        let mut bytes = [0; THING_BYTES];
        for (offset, word) in [
            (0, (IMAGE + THING_VTABLE_RVA) as u32),
            (TEMPLATE, template),
            (OWNER, owner),
            (POSITION, x.to_bits()),
            (POSITION + 4, 25.0f32.to_bits()),
            (POSITION + 8, 5.0f32.to_bits()),
        ] {
            bytes[offset..offset + 4].copy_from_slice(&word.to_le_bytes());
        }
        bytes
    }

    fn read_template(address: usize, bytes: &mut [u8]) -> io::Result<()> {
        let hash = match (address - TEMPLATE_HASH) as u32 {
            UNIT_TEMPLATE => PEACEKEEPER,
            BUILDING_TEMPLATE => BARRACKS,
            _ => panic!("unexpected read at {address:#x}"),
        };
        bytes.copy_from_slice(&hash.to_le_bytes());
        Ok(())
    }

    #[test]
    fn counts_local_units_and_caps_rows_without_counting_buildings_or_other_players() {
        let mut scan = UnitScan::new(IMAGE, LOCAL as usize).unwrap();
        let mut bytes = Vec::new();
        // The foreign unit's template is deliberately unreadable.
        bytes.extend(thing(OTHER, 0x600000, 30.0));
        bytes.extend(thing(LOCAL, BUILDING_TEMPLATE, 25.0));
        bytes.extend(thing(LOCAL, UNIT_TEMPLATE, f32::NAN));
        for _ in 0..MAX_ROWS + 2 {
            bytes.extend(thing(LOCAL, UNIT_TEMPLATE, 15.0));
        }
        scan.scan_chunk(BASE, &bytes, read_template).unwrap();
        let sample = scan.finish().unwrap();
        assert_eq!(sample.unit_count, MAX_ROWS as u32 + 3);
        assert_eq!(sample.units.len(), MAX_ROWS);
        assert_eq!(sample.units[0].template_hash, PEACEKEEPER);
        assert_eq!(sample.units[0].name, "维和步兵");
        assert_eq!(sample.units[0].position, [15.0, 25.0, 5.0]);
    }

    #[test]
    fn reads_objects_crossing_a_chunk_boundary() {
        let mut scan = UnitScan::new(IMAGE, LOCAL as usize).unwrap();
        let object = thing(LOCAL, UNIT_TEMPLATE, 15.0);
        scan.scan_chunk(BASE, &object[..64], |address, bytes| {
            if address == BASE {
                bytes.copy_from_slice(&object);
                return Ok(());
            }
            read_template(address, bytes)
        })
        .unwrap();
        assert_eq!(scan.finish().unwrap().unit_count, 1);
    }

    #[test]
    fn accepts_zero_units_when_objects_are_present() {
        let mut scan = UnitScan::new(IMAGE, LOCAL as usize).unwrap();
        let bytes = thing(LOCAL, BUILDING_TEMPLATE, 25.0);
        scan.scan_chunk(BASE, &bytes, read_template).unwrap();
        assert_eq!(scan.finish().unwrap().unit_count, 0);
        assert!(
            UnitScan::new(IMAGE, LOCAL as usize)
                .unwrap()
                .finish()
                .is_err()
        );
    }
}
