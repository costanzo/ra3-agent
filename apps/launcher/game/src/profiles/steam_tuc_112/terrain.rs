use crate::model::{MapLandmarks, MapTerrain};
use std::io;
#[cfg(windows)]
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
};

const MAX_FILE_BYTES: usize = 64 << 20;
const MAX_GRID_INTERVALS: u32 = 192;

#[cfg(windows)]
pub(crate) fn read(image: &Path, path: &[u8]) -> io::Result<MapTerrain> {
    let path = std::str::from_utf8(path).map_err(|_| invalid("map path is not UTF-8"))?;
    let name = Path::new(path)
        .file_stem()
        .and_then(|name| name.to_str())
        .ok_or_else(|| invalid("missing map name"))?;
    let root = image
        .parent()
        .and_then(Path::parent)
        .ok_or(io::ErrorKind::NotFound)?;
    let (bytes, source) = read_map_file(root, Path::new(path))?;
    let mut terrain = parse_map(name, &bytes)?;
    terrain.preview = source.preview(name).ok();
    Ok(terrain)
}

#[cfg(windows)]
enum MapSource {
    Loose(PathBuf),
    Archive { path: PathBuf, entry: PathBuf },
}

#[cfg(windows)]
impl MapSource {
    fn preview(self, name: &str) -> io::Result<Vec<u8>> {
        let art = format!("{name}_art.tga");
        let bytes = match self {
            Self::Loose(path) => read_file(File::open(path.with_file_name(art))?)?,
            Self::Archive { path, entry } => {
                let art = entry
                    .with_file_name(art)
                    .to_string_lossy()
                    .replace('/', "\\");
                read_archive_entry(&path, art.as_bytes())?.ok_or(io::ErrorKind::NotFound)?
            }
        };
        validate_preview(bytes)
    }
}

#[cfg(windows)]
fn read_map_file(root: &Path, path: &Path) -> io::Result<(Vec<u8>, MapSource)> {
    if path.is_absolute() {
        return Ok((
            read_file(File::open(path)?)?,
            MapSource::Loose(path.to_owned()),
        ));
    }
    if !safe_relative(path) {
        return Err(invalid("invalid relative map path"));
    }

    let mut candidates = vec![root.join(path)];
    if let Some(appdata) = std::env::var_os("APPDATA")
        && path
            .components()
            .next()
            .is_some_and(|part| part.as_os_str().eq_ignore_ascii_case("maps"))
    {
        candidates.push(PathBuf::from(appdata).join("Red Alert 3").join(path));
    }
    for candidate in candidates {
        if let Ok(file) = File::open(&candidate) {
            return Ok((read_file(file)?, MapSource::Loose(candidate)));
        }
    }

    let mut archives = Vec::new();
    collect_map_archives(
        root,
        "RA3_english_1.12.SkuDef".as_ref(),
        &mut HashSet::new(),
        &mut archives,
    )?;
    let entry = path.to_string_lossy().replace('/', "\\");
    for archive in archives {
        if let Some(bytes) = read_archive_entry(&archive, entry.as_bytes())? {
            return Ok((
                bytes,
                MapSource::Archive {
                    path: archive,
                    entry: path.to_owned(),
                },
            ));
        }
    }
    Err(io::ErrorKind::NotFound.into())
}

#[cfg(windows)]
fn validate_preview(bytes: Vec<u8>) -> io::Result<Vec<u8>> {
    let bytes = if matches!(bytes.as_slice(), [0x10 | 0x80, 0xfb, ..]) {
        refpack(&bytes)?
    } else {
        bytes
    };
    let header = bytes
        .get(..18)
        .ok_or_else(|| invalid("truncated map preview"))?;
    let width = usize::from(u16::from_le_bytes([header[12], header[13]]));
    let height = usize::from(u16::from_le_bytes([header[14], header[15]]));
    let bits = header[16];
    if header[1] != 0
        || header[2] != 2
        || !matches!(bits, 24 | 32)
        || !(1..=1024).contains(&width)
        || !(1..=1024).contains(&height)
        || 18 + usize::from(header[0]) + width * height * usize::from(bits / 8) > bytes.len()
    {
        return Err(invalid("unsupported map preview TGA"));
    }
    Ok(bytes)
}

#[cfg(windows)]
fn safe_relative(path: &Path) -> bool {
    path.components()
        .all(|part| matches!(part, Component::Normal(_)))
}

#[cfg(windows)]
fn collect_map_archives(
    root: &Path,
    path: &Path,
    seen: &mut HashSet<PathBuf>,
    archives: &mut Vec<PathBuf>,
) -> io::Result<()> {
    if !safe_relative(path) || !seen.insert(path.to_owned()) {
        return Ok(());
    }
    let config = fs::read_to_string(root.join(path))?;
    for line in config.lines() {
        let Some((command, argument)) = line.trim().split_once(char::is_whitespace) else {
            continue;
        };
        let argument = Path::new(argument.trim().trim_matches('"'));
        if !safe_relative(argument) {
            continue;
        }
        if command.eq_ignore_ascii_case("add-config") {
            collect_map_archives(root, argument, seen, archives)?;
        } else if command.eq_ignore_ascii_case("add-big")
            && argument.file_name().is_some_and(|name| {
                name.to_string_lossy()
                    .to_ascii_lowercase()
                    .starts_with("maps")
            })
        {
            archives.push(root.join(argument));
        }
    }
    Ok(())
}

#[cfg(windows)]
fn read_file(mut file: File) -> io::Result<Vec<u8>> {
    let size = file.metadata()?.len();
    if size > MAX_FILE_BYTES as u64 {
        return Err(invalid("map file is too large"));
    }
    let mut bytes = vec![0; size as usize];
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

#[cfg(windows)]
fn read_archive_entry(path: &Path, name: &[u8]) -> io::Result<Option<Vec<u8>>> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut header = [0; 16];
    file.read_exact(&mut header)?;
    if &header[..4] != b"BIG4" {
        return Err(invalid("invalid map archive header"));
    }
    let count = u32::from_be_bytes(header[8..12].try_into().unwrap()) as usize;
    let end = u32::from_be_bytes(header[12..16].try_into().unwrap()) as usize;
    let index_size = end
        .checked_sub(16)
        .filter(|size| *size <= MAX_FILE_BYTES && count <= *size / 9)
        .ok_or_else(|| invalid("invalid map archive index"))?;
    let mut index = vec![0; index_size];
    file.read_exact(&mut index)?;
    let mut entries = index.as_slice();
    for _ in 0..count {
        let record = entries
            .get(..8)
            .ok_or_else(|| invalid("truncated map archive index"))?;
        entries = &entries[8..];
        let end = entries
            .iter()
            .position(|byte| *byte == 0)
            .ok_or_else(|| invalid("unterminated map archive name"))?;
        let entry = &entries[..end];
        entries = &entries[end + 1..];
        if entry.len() == name.len()
            && entry.iter().zip(name).all(|(left, right)| {
                let left = if *left == b'/' { b'\\' } else { *left };
                left.eq_ignore_ascii_case(right)
            })
        {
            let offset = u32::from_be_bytes(record[..4].try_into().unwrap()) as u64;
            let size = u32::from_be_bytes(record[4..].try_into().unwrap()) as usize;
            if size > MAX_FILE_BYTES
                || offset < index.len() as u64 + 16
                || offset + size as u64 > file.metadata()?.len()
            {
                return Err(invalid("map archive entry is out of bounds"));
            }
            file.seek(SeekFrom::Start(offset))?;
            let mut bytes = vec![0; size];
            file.read_exact(&mut bytes)?;
            return Ok(Some(bytes));
        }
    }
    Ok(None)
}

fn parse_map(name: &str, bytes: &[u8]) -> io::Result<MapTerrain> {
    let outer;
    let bytes = if bytes.starts_with(b"CkMp") || bytes.starts_with(b"EAR\0") {
        bytes
    } else {
        outer = refpack(bytes)?;
        &outer
    };
    let inner;
    let bytes = if bytes.starts_with(b"EAR\0") {
        inner = refpack(
            bytes
                .get(8..)
                .ok_or_else(|| invalid("truncated EAR header"))?,
        )?;
        &inner
    } else {
        bytes
    };

    let mut chunks = Reader(bytes);
    if chunks.take(4)? != b"CkMp" {
        return Err(invalid("invalid map chunk header"));
    }
    let names = chunks.u32()?;
    if names > 8192 {
        return Err(invalid("map chunk dictionary is too large"));
    }
    let mut height_id = None;
    let mut water_id = None;
    let mut objects_id = None;
    let mut object_id = None;
    let mut waypoint_id = None;
    for _ in 0..names {
        let length = chunks.string_length()?;
        let name = chunks.take(length)?;
        let id = chunks.u32()?;
        match name {
            b"HeightMapData" => height_id = Some(id),
            b"GlobalWaterSettings" => water_id = Some(id),
            b"ObjectsList" => objects_id = Some(id),
            b"Object" => object_id = Some(id),
            b"waypointName" => waypoint_id = Some(id),
            _ => {}
        }
    }

    let mut height = None;
    let mut water = None;
    let mut objects = None;
    while !chunks.0.is_empty() {
        let id = chunks.u32()?;
        let version = chunks.u16()?;
        let length = chunks.u32()? as usize;
        let mut chunk = Reader(chunks.take(length)?);
        if Some(id) == height_id && version == 6 {
            height = Some(chunk);
        } else if Some(id) == objects_id && version == 3 {
            objects = Some(chunk);
        } else if Some(id) == water_id && version == 1 && chunk.0.len() >= 8 {
            let enabled = chunk.u32()?;
            let height = f32::from_bits(chunk.u32()?);
            water = (enabled == 1 && height.is_finite()).then_some(height);
        }
    }
    let mut terrain = read_heights(
        name,
        height.ok_or_else(|| invalid("map has no supported height grid"))?,
        water,
    )?;
    // Optional map annotations must never prevent loading the height grid.
    if let (Some(data), Some(id)) = (objects, object_id) {
        terrain.landmarks =
            read_landmarks(data, id, waypoint_id, terrain.width, terrain.height).ok();
    }
    Ok(terrain)
}

fn read_landmarks(
    mut data: Reader<'_>,
    object_id: u32,
    waypoint_id: Option<u32>,
    width: u32,
    height: u32,
) -> io::Result<MapLandmarks> {
    let mut result = MapLandmarks::default();
    while !data.0.is_empty() {
        let id = data.u32()?;
        let version = data.u16()?;
        let length = data.u32()? as usize;
        let mut object = Reader(data.take(length)?);
        if id != object_id {
            continue;
        }
        if version != 3 {
            return Err(invalid("unsupported map object"));
        }
        let x = f32::from_bits(object.u32()?);
        let y = f32::from_bits(object.u32()?);
        object.take(4)?; // Relative Z, not a world elevation.
        let angle = f32::from_bits(object.u32()?);
        object.take(4)?;
        let length = object.u16()? as usize;
        if !(0.0..=width as f32).contains(&x) || !(0.0..=height as f32).contains(&y) {
            continue;
        }
        match object.take(length)? {
            b"OreNode" if angle.is_finite() => result.ore_nodes.push(([x, y], angle)),
            b"*Waypoints/Waypoint" => {
                if let Some(slot) = start_slot(object, waypoint_id)?
                    && !result.starts.iter().any(|(n, _)| *n == slot)
                {
                    result.starts.push((slot, [x, y]));
                }
            }
            _ => {}
        }
        if result.ore_nodes.len() > 512 {
            return Err(invalid("too many ore nodes"));
        }
    }
    result.starts.sort_by_key(|(slot, _)| *slot);
    Ok(result)
}

fn start_slot(mut properties: Reader<'_>, waypoint_id: Option<u32>) -> io::Result<Option<u8>> {
    for _ in 0..properties.u16()? {
        let field = properties.u32()?;
        match field & 255 {
            0 => {
                properties.take(1)?;
            }
            1 | 2 => {
                properties.take(4)?;
            }
            3 => {
                let len = properties.u16()? as usize;
                let bytes = properties.take(len)?;
                if Some(field >> 8) == waypoint_id {
                    return Ok(std::str::from_utf8(bytes)
                        .ok()
                        .and_then(|s| s.strip_prefix("Player_"))
                        .and_then(|s| s.strip_suffix("_Start"))
                        .and_then(|s| s.parse::<u8>().ok())
                        .filter(|slot| *slot > 0));
                }
            }
            _ => return Ok(None),
        }
    }
    Ok(None)
}

fn read_heights(
    name: &str,
    mut data: Reader<'_>,
    water_height: Option<f32>,
) -> io::Result<MapTerrain> {
    let raw_width = data.u32()?;
    let raw_height = data.u32()?;
    let border = data.u32()?;
    let region_count = data.u32()?;
    let region_bytes = (region_count as usize)
        .checked_mul(16)
        .ok_or_else(|| invalid("too many map borders"))?;
    data.take(region_bytes)?;

    let sample_count = data.u32()?;
    let raw_size = (sample_count as usize)
        .checked_mul(2)
        .ok_or_else(|| invalid("too many map samples"))?;
    if raw_width.checked_mul(raw_height) != Some(sample_count) || raw_size != data.0.len() {
        return Err(invalid("invalid height grid dimensions"));
    }
    let border_size = border
        .checked_mul(2)
        .ok_or_else(|| invalid("invalid map border"))?;
    let extent = |raw: u32| {
        raw.checked_sub(border_size)
            .filter(|size| (2..=16384).contains(size))
            .ok_or_else(|| invalid("invalid playable map extent"))
    };
    let width = extent(raw_width)?;
    let height = extent(raw_height)?;
    let stride = width.max(height).div_ceil(MAX_GRID_INTERVALS);
    let columns = width.div_ceil(stride) + 1;
    let rows = height.div_ceil(stride) + 1;
    let mut elevations = Vec::with_capacity((columns * rows) as usize);
    for row in 0..rows {
        let y = ((row * stride).min(height) + border).min(raw_height - 1);
        for column in 0..columns {
            let x = ((column * stride).min(width) + border).min(raw_width - 1);
            let offset = ((y as usize * raw_width as usize) + x as usize) * 2;
            let sample = u16::from_le_bytes(data.0[offset..offset + 2].try_into().unwrap());
            elevations.push(f32::from(sample) / 25.6);
        }
    }
    Ok(MapTerrain {
        name: name.to_owned(),
        width: width * 10,
        height: height * 10,
        step: stride * 10,
        columns,
        rows,
        water_height,
        elevations,
        landmarks: None,
        preview: None,
    })
}

fn refpack(bytes: &[u8]) -> io::Result<Vec<u8>> {
    let mut data = Reader(bytes);
    let header = data.take(5)?;
    if !matches!(header[0], 0x10 | 0x80) || header[1] != 0xfb {
        return Err(invalid("invalid RefPack header"));
    }
    let size = if header[0] == 0x10 {
        u32::from_be_bytes([0, header[2], header[3], header[4]])
    } else {
        u32::from_le_bytes([header[2], header[3], header[4], 0])
    } as usize;
    if size == 0 || size > MAX_FILE_BYTES {
        return Err(invalid("invalid RefPack size"));
    }
    let mut out = Vec::with_capacity(size);
    loop {
        let tag = data.take(1)?[0] as usize;
        let (literal, length, distance) = match tag {
            0..=0x7f => (
                tag & 3,
                ((tag & 0x1c) >> 2) + 3,
                ((tag & 0x60) << 3) + data.take(1)?[0] as usize + 1,
            ),
            0x80..=0xbf => {
                let extra = data.take(2)?;
                (
                    (extra[0] >> 6) as usize,
                    (tag & 0x3f) + 4,
                    (((extra[0] & 0x3f) as usize) << 8) + extra[1] as usize + 1,
                )
            }
            0xc0..=0xdf => {
                let extra = data.take(3)?;
                (
                    tag & 3,
                    ((tag & 0x0c) << 6) + extra[2] as usize + 5,
                    ((tag & 0x10) << 12) + ((extra[0] as usize) << 8) + extra[1] as usize + 1,
                )
            }
            0xe0..=0xfb => (((tag & 0x1f) << 2) + 4, 0, 0),
            _ => (tag & 3, 0, 0),
        };
        if out.len() + literal + length > size || distance > out.len() + literal {
            return Err(invalid("invalid RefPack back-reference"));
        }
        out.extend_from_slice(data.take(literal)?);
        for _ in 0..length {
            out.push(out[out.len() - distance]);
        }
        if tag >= 0xfc {
            return if out.len() == size {
                Ok(out)
            } else {
                Err(invalid("truncated RefPack output"))
            };
        }
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, length: usize) -> io::Result<&'a [u8]> {
        let (part, rest) = self
            .0
            .split_at_checked(length)
            .ok_or_else(|| invalid("truncated map data"))?;
        self.0 = rest;
        Ok(part)
    }

    fn u16(&mut self) -> io::Result<u16> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }

    fn u32(&mut self) -> io::Result<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }

    fn string_length(&mut self) -> io::Result<usize> {
        let mut length = 0;
        for shift in [0, 7] {
            let byte = self.take(1)?[0];
            length |= usize::from(byte & 0x7f) << shift;
            if byte < 0x80 {
                return Ok(length);
            }
        }
        Err(invalid("map chunk name is too long"))
    }
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_overlapping_refpack_references() {
        assert_eq!(
            refpack(&[
                0x10, 0xfb, 0, 0, 8, 0xe0, b'a', b'b', b'c', b'd', 0x04, 0x03, 0xfc
            ])
            .unwrap(),
            b"abcdabcd"
        );
        assert!(refpack(&[0x10, 0xfb, 0, 0, 3, 0, 3, 0xfc]).is_err());
    }

    #[test]
    fn reads_only_static_mines_and_named_player_starts() {
        let mut bytes = Vec::new();
        for (kind, slot) in [
            ("OreNode", ""),
            ("OilDerrick", ""),
            ("*Waypoints/Waypoint", "Player_2_Start"),
            ("*Waypoints/Waypoint", "Rally"),
        ] {
            let mut body = [25f32, 50., 0., -1.5, 0.]
                .into_iter()
                .flat_map(f32::to_le_bytes)
                .collect::<Vec<_>>();
            body.extend((kind.len() as u16).to_le_bytes());
            body.extend(kind.as_bytes());
            body.extend([1, 0, 3, 56, 0, 0]);
            body.extend((slot.len() as u16).to_le_bytes());
            body.extend(slot.as_bytes());
            bytes.extend([41, 0, 0, 0, 3, 0]);
            bytes.extend((body.len() as u32).to_le_bytes());
            bytes.extend(body);
        }
        let read = |data: &[u8], width| read_landmarks(Reader(data), 41, Some(56), width, 100);
        let data = read(&bytes, 100).unwrap();
        assert_eq!(data.starts, vec![(2, [25., 50.])]);
        assert_eq!(data.ore_nodes, vec![([25., 50.], -1.5)]);
        assert!(read(&bytes, 10).unwrap().ore_nodes.is_empty());
        assert!(read(&bytes[..bytes.len() - 1], 100).is_err());
        bytes[4] = 5;
        assert!(read(&bytes, 100).is_err());
    }

    #[test]
    fn reads_playable_height_grid_in_world_coordinates() {
        let raw = [6u32, 5, 1, 1, 0, 0, 4, 3, 30];
        let heights = (0..30u16).map(|value| value * 256);
        let mut height_chunk = Vec::new();
        height_chunk.extend(raw.into_iter().flat_map(u32::to_le_bytes));
        height_chunk.extend(heights.flat_map(u16::to_le_bytes));
        let mut map =
            b"CkMp\x02\0\0\0\x0dHeightMapData\x05\0\0\0\x13GlobalWaterSettings\x06\0\0\0".to_vec();
        map.extend_from_slice(&[5, 0, 0, 0, 6, 0]);
        map.extend_from_slice(&(height_chunk.len() as u32).to_le_bytes());
        map.extend(height_chunk);
        map.extend_from_slice(&[6, 0, 0, 0, 1, 0, 8, 0, 0, 0, 1, 0, 0, 0]);
        map.extend_from_slice(&150f32.to_le_bytes());
        let terrain = parse_map("sample", &map).unwrap();
        assert_eq!(terrain.name, "sample");
        assert!(terrain.landmarks.is_none());
        assert_eq!((terrain.width, terrain.height, terrain.step), (40, 30, 10));
        assert_eq!((terrain.columns, terrain.rows), (5, 4));
        assert_eq!(terrain.water_height, Some(150.0));
        assert_eq!(&terrain.elevations[..6], &[70., 80., 90., 100., 110., 130.]);
        assert_eq!(terrain.elevations[19], 290.);
    }
}
