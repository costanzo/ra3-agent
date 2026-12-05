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
