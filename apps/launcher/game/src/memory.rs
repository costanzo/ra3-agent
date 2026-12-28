use std::io;

pub(crate) fn read_value(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    offset: usize,
) -> io::Result<u32> {
    let mut bytes = [0; 4];
    read(checked_address(base, offset)?, &mut bytes)?;
    Ok(u32::from_le_bytes(bytes))
}

pub(crate) fn matches_bytes(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    address: usize,
    expected: &[u8],
) -> io::Result<bool> {
    let mut actual = vec![0; expected.len()];
    read(address, &mut actual)?;
    Ok(actual == expected)
}

pub(crate) fn checked_address(base: usize, offset: usize) -> io::Result<usize> {
    base.checked_add(offset)
        .filter(|address| *address <= u32::MAX as usize)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "invalid 32-bit game address"))
}

pub(crate) fn valid_pointer(pointer: u32) -> bool {
    pointer >= 0x10000 && pointer.is_multiple_of(4)
}

pub(crate) fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_the_entire_expected_region_and_propagates_incomplete_reads() {
        let data = [1, 2, 3, 4, 5];
        let mut read = |address: usize, dst: &mut [u8]| {
            let bytes = data
                .get(address..address + dst.len())
                .ok_or(io::ErrorKind::UnexpectedEof)?;
            dst.copy_from_slice(bytes);
            Ok(())
        };
        assert!(matches_bytes(&mut read, 1, &[2, 3, 4]).unwrap());
        assert!(!matches_bytes(&mut read, 1, &[2, 3, 0]).unwrap());
        assert_eq!(
            matches_bytes(&mut read, 3, &[4, 5, 0]).unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
    }
}
