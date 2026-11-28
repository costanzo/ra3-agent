use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};

use sha2::{Digest, Sha256};

use super::{credits, retail};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BuildSupport {
    Unknown,
    Supported,
    Unsupported,
}

pub struct BuildInspection {
    pub fingerprint: String,
    pub support: BuildSupport,
    pub money_vtables: Vec<u32>,
}

pub fn inspect(path: &Path, process_identity_known: bool) -> io::Result<BuildInspection> {
    let mut file = File::open(path)?;
    let mut dos = [0; 64];
    file.read_exact(&mut dos)?;
    let pe_offset = u32::from_le_bytes(dos[60..64].try_into().unwrap());
    if &dos[..2] != b"MZ" || pe_offset < dos.len() as u32 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid DOS header",
        ));
    }
    file.seek(SeekFrom::Start(u64::from(pe_offset)))?;
    let mut coff = [0; 24];
    file.read_exact(&mut coff)?;
    let optional_size = u16::from_le_bytes(coff[20..22].try_into().unwrap());
    if &coff[..4] != b"PE\0\0" || optional_size < 60 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid PE header",
        ));
    }

    let mut optional = [0; 60];
    file.read_exact(&mut optional)?;
    let machine = u16::from_le_bytes(coff[4..6].try_into().unwrap());
    let timestamp = u32::from_le_bytes(coff[8..12].try_into().unwrap());
    let entry_point = u32::from_le_bytes(optional[16..20].try_into().unwrap());
    let image_size = u32::from_le_bytes(optional[56..60].try_into().unwrap());
    let fingerprint = format!("{machine:04x}-{timestamp:08x}-{image_size:08x}-{entry_point:08x}");
    let pe_magic = u16::from_le_bytes(optional[..2].try_into().unwrap());
    if machine != 0x014c || pe_magic != 0x10b || fingerprint != retail::PE_FINGERPRINT {
        return Ok(BuildInspection {
            fingerprint,
            support: BuildSupport::Unsupported,
            money_vtables: Vec::new(),
        });
    }
    if !process_identity_known {
        return Ok(BuildInspection {
            fingerprint,
            support: BuildSupport::Unknown,
            money_vtables: Vec::new(),
        });
    }

    file.seek(SeekFrom::Start(0))?;
    let mut image = Vec::new();
    file.take(retail::IMAGE_BYTES + 1).read_to_end(&mut image)?;
    if image.len() as u64 != retail::IMAGE_BYTES
        || format!("{:x}", Sha256::digest(&image)) != retail::SHA256
    {
        return Ok(BuildInspection {
            fingerprint,
            support: BuildSupport::Unsupported,
            money_vtables: Vec::new(),
        });
    }
    Ok(BuildInspection {
        fingerprint,
        support: BuildSupport::Supported,
        money_vtables: credits::find_vtables(&image, pe_offset as usize, optional_size as usize),
    })
}
