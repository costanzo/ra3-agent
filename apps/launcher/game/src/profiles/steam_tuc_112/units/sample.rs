//! Short-lived reads for observation only. Order validation uses the original reader.

use super::{MODULES, object_details, unit_orders, word};
use crate::memory::{read_value, valid_pointer};
use std::io;

#[derive(Default)]
pub(super) struct Template {
    hash: Option<u32>,
    kinds: Option<(u32, u32)>,
}

impl Template {
    pub(super) fn hash(
        &mut self,
        read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
        address: u32,
    ) -> io::Result<u32> {
        if let Some(hash) = self.hash {
            return Ok(hash);
        }
        let hash = read_value(read, address as usize, 0)?;
        self.hash = Some(hash);
        Ok(hash)
    }

    pub(super) fn kinds(
        &mut self,
        read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
        template: u32,
    ) -> (Option<u32>, Option<u32>) {
        const LOW: usize = 0xc0;
        const VEHICLE: usize = 0xd8;
        if let Some((low, vehicle)) = self.kinds {
            return (Some(low), Some(vehicle));
        }
        let Some(start) = template.checked_add(LOW as u32) else {
            return (None, None);
        };
        let mut fields = buffered::<{ VEHICLE - LOW + 4 }>(read, start);
        // Preserve the aircraft flag when only the first word is readable.
        let low = read_value(&mut fields, template as usize, LOW).ok();
        let vehicle = low.and_then(|_| read_value(&mut fields, template as usize, VEHICLE).ok());
        self.kinds = low.zip(vehicle);
        (low, vehicle)
    }
}

// Only buffer a known range once its first field is actually requested. In
// particular a short, null-terminated module list may end at a page boundary.
fn buffered<const N: usize>(
    mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    start: u32,
) -> impl FnMut(usize, &mut [u8]) -> io::Result<()> {
    let mut enabled = valid_pointer(start) && start.checked_add(N as u32 - 1).is_some();
    let start = start as usize;
    let mut bytes = [0; N];
    let mut loaded = false;
    move |address, out| {
        let offset = address.wrapping_sub(start);
        if !enabled || out.len() != 4 || offset > N - 4 {
            return read(address, out);
        }
        if !loaded {
            if let Err(error) = read(start, &mut bytes) {
                enabled = false;
                return if N == 4 {
                    Err(error)
                } else {
                    read(address, out)
                };
            }
            loaded = true;
        }
        out.copy_from_slice(&bytes[offset..offset + 4]);
        Ok(())
    }
}

// Cap lookahead on null-terminated lists. Longer lists use individual reads
// beyond this prefix with the usual limit.
const MODULE_PREFIX: usize = 16 * 4;

pub(super) fn unit_reader(
    read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    thing: &[u8],
) -> impl FnMut(usize, &mut [u8]) -> io::Result<()> {
    let read = buffered::<MODULE_PREFIX>(read, word(thing, MODULES));
    let read =
        buffered::<{ unit_orders::STANCE_VALUE + 4 }>(read, word(thing, unit_orders::STANCES));
    buffered::<{ unit_orders::AI_STATE_MACHINE + 4 }>(read, word(thing, unit_orders::AI))
}

pub(super) fn building_reader(
    read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    address: u32,
    thing: &[u8],
) -> impl FnMut(usize, &mut [u8]) -> io::Result<()> {
    let read = buffered::<MODULE_PREFIX>(read, word(thing, MODULES));
    let read = buffered::<{ object_details::REPAIR_FLAGS + 4 }>(
        read,
        word(thing, object_details::REPAIR_MODULE),
    );
    // Availability is shared by control, clearance and production options.
    let flags = address
        .checked_add(object_details::BUILDING_FLAGS as u32)
        .unwrap_or(0);
    buffered::<4>(read, flags)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::steam_tuc_112::layout::{TEMPLATE, THING_BYTES};

    #[test]
    fn a_partial_template_is_retried_and_a_missing_vehicle_kind_does_not_hide_the_low_word() {
        let mut template = Template::default();
        let mut read = |address, bytes: &mut [u8]| {
            if bytes.len() != 4 || address != 0x100c0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            bytes.copy_from_slice(&42u32.to_le_bytes());
            Ok(())
        };
        assert_eq!(template.kinds(&mut read, 0x10000), (Some(42), None));
        assert!(template.hash(&mut read, 0x10008).is_err());
        let mut recovered = |_, bytes: &mut [u8]| {
            bytes.fill(0);
            Ok(())
        };
        assert_eq!(template.hash(&mut recovered, 0x10008).unwrap(), 0);
        assert_eq!(template.kinds(&mut recovered, 0x10000), (Some(0), Some(0)));
    }

    #[test]
    fn building_reads_share_flags_and_batch_module_pointers_and_repair_fields() {
        use object_details::*;
        const BUILDING: u32 = 0x10000;
        const KIND: u32 = 0x20000;
        const LIST: u32 = 0x30000;
        const REPAIR: u32 = 0x40000;
        let mut thing = [0; THING_BYTES];
        for (offset, value) in [(TEMPLATE, KIND), (MODULES, LIST), (REPAIR_MODULE, REPAIR)] {
            thing[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        }
        // Seven ordinary modules followed by a production module and a terminator.
        let mut list = [0u8; MODULE_PREFIX];
        for i in 0..8 {
            list[i * 4..i * 4 + 4].copy_from_slice(&(0x50000 + i as u32 * 0x100).to_le_bytes());
        }
        let mut repair = [0; REPAIR_FLAGS + 4];
        repair[..4].copy_from_slice(&(REPAIR_VTABLE as u32).to_le_bytes());
        repair[8..12].copy_from_slice(&BUILDING.to_le_bytes());
        repair[REPAIR_FLAGS] = 1;
        fn check(mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>, thing: &[u8]) {
            assert!(
                read_production(&mut read, 0, LIST)
                    .unwrap()
                    .items
                    .is_empty()
            );
            let control = building_control(&mut read, 0, BUILDING, thing).unwrap();
            assert_eq!(control.repairing, Some(true));
            assert_eq!(producer_ready(&mut read, BUILDING, thing), Some(true));
        }
        for (batch, expected) in [(false, 26), (true, 15)] {
            let mut calls = 0;
            let read = |address: usize, bytes: &mut [u8]| {
                calls += 1;
                match address as u32 {
                    a if (LIST..LIST + list.len() as u32).contains(&a) => {
                        let start = (a - LIST) as usize;
                        bytes.copy_from_slice(&list[start..start + bytes.len()]);
                    }
                    a if (REPAIR..REPAIR + repair.len() as u32).contains(&a) => {
                        let start = (a - REPAIR) as usize;
                        bytes.copy_from_slice(&repair[start..start + bytes.len()]);
                    }
                    0x50000..=0x50600 | 0x50734 | 0x50738 => bytes.fill(0),
                    0x50700 => bytes.copy_from_slice(&0x846c38u32.to_le_bytes()),
                    a if a == KIND + STRUCTURE_KIND as u32 => {
                        bytes.copy_from_slice(&STRUCTURE_MASK.to_le_bytes())
                    }
                    a if a == KIND + UNSALEABLE_KIND as u32
                        || a == BUILDING + BUILDING_FLAGS as u32 =>
                    {
                        bytes.fill(0)
                    }
                    _ => return Err(io::ErrorKind::NotFound.into()),
                }
                Ok(())
            };
            if batch {
                check(building_reader(read, BUILDING, &thing), &thing);
            } else {
                check(read, &thing);
            }
            assert_eq!(calls, expected);
        }
    }

    #[test]
    fn a_short_module_list_falls_back_to_individual_pointers() {
        const LIST: u32 = 0x1fffc;
        let mut requests = Vec::new();
        {
            let mut read = buffered::<MODULE_PREFIX>(
                |address, bytes: &mut [u8]| {
                    requests.push((address, bytes.len()));
                    if address != LIST as usize || bytes.len() != 4 {
                        return Err(io::ErrorKind::UnexpectedEof.into());
                    }
                    bytes.fill(0);
                    Ok(())
                },
                LIST,
            );
            assert_eq!(read_value(&mut read, LIST as usize, 0).unwrap(), 0);
            assert!(read_value(&mut read, LIST as usize, 4).is_err());
        }
        assert_eq!(
            requests,
            [(0x1fffc, MODULE_PREFIX), (0x1fffc, 4), (0x20000, 4)]
        );
    }
}
