//! Readable game state for the Steam TUC 1.12 image selected by its full file hash.

use std::io;

use super::{
    credits,
    players::{self, MAX_PLAYERS, PLAYER_INDEX, PLAYER_TEAM, PlayerEntry, Power},
    units::{self, StructuresSnapshot, UnitSnapshot},
};

#[cfg(windows)]
pub const PE_FINGERPRINT: &str = "014c-50185c01-00950000-000d3ccd";
#[cfg(windows)]
pub const SHA256: &str = "dc54c54aa40d48bf2605cd5616f01e19fb1b3859b9dbe03dfa6dc28e6921e4b0";
#[cfg(windows)]
pub const IMAGE_BYTES: u64 = 9_402_416;

// Module-relative locations verified against the Steam TUC executable above.
const GAME_LOGIC: usize = 0x8dde84;
const SCRIPT_ENGINE: usize = 0x8e2330;
pub(super) const PLAYER_CONTEXT: usize = 0x8ede2c;
const MAP_PATH: usize = 0x98;
pub(super) const LOCAL_PLAYER: usize = 0x28;
const MAX_PATH_BYTES: usize = 260;
const PAGE_BYTES: usize = 4096;

#[derive(Debug)]
pub enum Observation {
    Menu,
    Loading,
    InMatch {
        player: LocalMatch,
        color: Option<u32>,
        credits: Option<i32>,
        power: Option<Power>,
        protocol_points: Option<u32>,
        units: Option<io::Result<MatchUnits>>,
    },
}

#[derive(Debug)]
pub struct MatchUnits {
    pub local: UnitSnapshot,
    pub allies: Option<Vec<AllyUnits>>,
    pub enemies: Option<Vec<EnemyUnits>>,
    pub map_structures: StructuresSnapshot,
}

#[derive(Debug)]
pub struct AllyUnits {
    pub id: u32,
    pub color: Option<u32>,
    pub credits: Option<i32>,
    pub power: Option<Power>,
    pub protocol_points: Option<u32>,
    pub units: UnitSnapshot,
}

#[derive(Debug)]
pub struct EnemyUnits {
    pub id: u32,
    pub color: Option<u32>,
    pub unit_count: u32,
    pub units: Vec<units::Unit>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalMatch {
    pub player_id: u32,
    pub(super) game_logic: usize,
    script_engine: usize,
    context: usize,
    pub(super) player: usize,
    team: usize,
    map_path: Vec<u8>,
}

#[cfg(test)]
fn observe_fixture(
    image_base: usize,
    read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
) -> io::Result<Observation> {
    observe(image_base, read, false)
}

pub fn observe(
    image_base: usize,
    mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    capture_units: bool,
) -> io::Result<Observation> {
    let observation = observe_once(image_base, &mut read)?;
    let Observation::InMatch { player, .. } = observation else {
        return Ok(observation);
    };
    let credits = credits::read_balance(&mut read, image_base, player.player, player.player_id);
    let color = players::read_color(&mut read, player.player);
    let power = players::read_power(&mut read, player.player);
    let protocol_points = players::read_protocol_points(&mut read, player.player);
    let units = capture_units.then(|| read_match_units(&mut read, image_base, &player));
    match observe_once(image_base, &mut read)? {
        Observation::InMatch { player: latest, .. } if latest == player => {
            Ok(Observation::InMatch {
                player,
                color,
                credits,
                power,
                protocol_points,
                units,
            })
        }
        _ => Ok(Observation::Loading),
    }
}

fn read_match_units(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    image_base: usize,
    player: &LocalMatch,
) -> io::Result<MatchUnits> {
    let local = PlayerEntry {
        id: player.player_id,
        address: player.player,
    };
    let roster = players::read_roster(read, image_base, player.context, local).unwrap_or_default();
    let mut owners = vec![local.address];
    owners.extend(roster.allies.iter().flatten().map(|ally| ally.address));
    let enemy_owners: Vec<_> = roster
        .enemies
        .iter()
        .flatten()
        .map(|enemy| enemy.address)
        .collect();
    let map_owners = players::map_owners(read, player.context);
    let samples = units::read_snapshots(
        read,
        image_base,
        player.game_logic,
        &owners,
        &enemy_owners,
        &map_owners,
    )?;
    let mut player_samples = samples.players.into_iter();
    let local_units = player_samples.next().expect("local unit snapshot");
    let allies = roster.allies.as_ref().map(|allies| {
        allies
            .iter()
            .zip(player_samples)
            .map(|(ally, units)| AllyUnits {
                id: ally.id,
                color: players::read_color(read, ally.address),
                credits: credits::read_balance(read, image_base, ally.address, ally.id),
                power: players::read_power(read, ally.address),
                protocol_points: players::read_protocol_points(read, ally.address),
                units,
            })
            .collect()
    });
    let latest = players::read_roster(read, image_base, player.context, local).unwrap_or_default();
    let enemies = roster
        .enemies
        .filter(|enemies| Some(enemies) == latest.enemies.as_ref())
        .zip(samples.enemies)
        .map(|(enemies, samples)| {
            enemies
                .into_iter()
                .zip(samples)
                .map(|(enemy, sample)| EnemyUnits {
                    id: enemy.id,
                    color: players::read_color(read, enemy.address),
                    unit_count: sample.unit_count,
                    units: sample.units,
                })
                .collect()
        });
    Ok(MatchUnits {
        local: local_units,
        allies: allies.filter(|_| roster.allies == latest.allies),
        enemies,
        map_structures: samples.map_structures,
    })
}

pub(super) fn observe_once(
    image_base: usize,
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
) -> io::Result<Observation> {
    let game_logic = read_value(read, image_base, GAME_LOGIC)? as usize;
    let script_engine = read_value(read, image_base, SCRIPT_ENGINE)? as usize;
    let context = read_value(read, image_base, PLAYER_CONTEXT)? as usize;
    if game_logic == 0 && script_engine == 0 {
        return Ok(Observation::Menu);
    }
    if game_logic < 0x10000 || script_engine < 0x10000 || context < 0x10000 {
        return Ok(Observation::Loading);
    }

    let path = read_value(read, game_logic, MAP_PATH)? as usize;
    let player = read_value(read, context, LOCAL_PLAYER)? as usize;
    if path < 0x10000 || player < 0x10000 {
        return Ok(Observation::Loading);
    }

    let player_id = read_value(read, player, PLAYER_INDEX)?;
    let team = read_value(read, player, PLAYER_TEAM)? as usize;
    if player_id as usize >= MAX_PLAYERS || team < 0x10000 {
        return Ok(Observation::Loading);
    }

    let Some(map_path) = read_map_path(read, path)? else {
        return Ok(Observation::Loading);
    };
    Ok(Observation::InMatch {
        player: LocalMatch {
            player_id,
            game_logic,
            script_engine,
            context,
            player,
            team,
            map_path,
        },
        color: None,
        credits: None,
        power: None,
        protocol_points: None,
        units: None,
    })
}

pub(super) fn read_value(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    offset: usize,
) -> io::Result<u32> {
    let mut bytes = [0; 4];
    read(checked_address(base, offset)?, &mut bytes)?;
    Ok(u32::from_le_bytes(bytes))
}

fn read_map_path(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    address: usize,
) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = [0; MAX_PATH_BYTES];
    let first_page = (PAGE_BYTES - address % PAGE_BYTES).min(bytes.len());
    read(address, &mut bytes[..first_page])?;
    if first_page < bytes.len() && !bytes[..first_page].contains(&0) {
        read(
            checked_address(address, first_page)?,
            &mut bytes[first_page..],
        )?;
    }
    Ok(bytes
        .iter()
        .position(|byte| *byte == 0)
        .map(|end| &bytes[..end])
        .filter(|path| path.len() > 4 && path[path.len() - 4..].eq_ignore_ascii_case(b".map"))
        .map(<[u8]>::to_vec))
}

pub(super) fn checked_address(base: usize, offset: usize) -> io::Result<usize> {
    base.checked_add(offset)
        .filter(|address| *address <= u32::MAX as usize)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "invalid 32-bit game address"))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    const IMAGE: usize = 0x500000;
    const WORLD: usize = 0x1100000;
    const CONTEXT: usize = 0x1300000;
    const PLAYER: usize = 0x1400000;
    const PATH: usize = 0x1500ffe;

    fn put_word(memory: &mut BTreeMap<usize, u8>, address: usize, value: u32) {
        memory.extend((address..).zip(value.to_le_bytes()));
    }

    fn fixture() -> BTreeMap<usize, u8> {
        let mut memory = BTreeMap::new();
        for (address, value) in [
            (IMAGE + GAME_LOGIC, WORLD as u32),
            (IMAGE + SCRIPT_ENGINE, 0x1200000),
            (IMAGE + PLAYER_CONTEXT, CONTEXT as u32),
            (WORLD + MAP_PATH, PATH as u32),
            (CONTEXT + LOCAL_PLAYER, PLAYER as u32),
            (PLAYER + PLAYER_INDEX, 0),
            (PLAYER + PLAYER_TEAM, 0x1600000),
        ] {
            put_word(&mut memory, address, value);
        }
        let mut path = [0; MAX_PATH_BYTES];
        path[..8].copy_from_slice(b"demo.map");
        memory.extend((PATH..).zip(path));
        memory
    }

    fn read(memory: &BTreeMap<usize, u8>, address: usize, bytes: &mut [u8]) -> io::Result<()> {
        for (offset, byte) in bytes.iter_mut().enumerate() {
            *byte = *memory
                .get(&(address + offset))
                .ok_or_else(|| io::Error::other("unreadable fixture address"))?;
        }
        Ok(())
    }

    #[test]
    fn identifies_local_player_zero_and_discards_menu_state() {
        let mut memory = fixture();
        let observation = observe_fixture(IMAGE, |address, bytes| read(&memory, address, bytes));
        assert!(matches!(
            observation,
            Ok(Observation::InMatch { player, color: None, credits: None, power: None, protocol_points: None, units: None }) if player.player_id == 0
        ));

        put_word(&mut memory, IMAGE + GAME_LOGIC, 0);
        put_word(&mut memory, IMAGE + SCRIPT_ENGINE, 0);
        assert!(matches!(
            observe_fixture(IMAGE, |address, bytes| read(&memory, address, bytes)),
            Ok(Observation::Menu)
        ));
    }

    #[test]
    fn rejects_a_match_that_changes_between_reads() {
        let mut memory = fixture();
        let mut world_reads = 0;
        let observation = observe(
            IMAGE,
            |address, bytes| {
                if address == IMAGE + GAME_LOGIC {
                    world_reads += 1;
                    if world_reads == 2 {
                        put_word(&mut memory, PLAYER + PLAYER_INDEX, 3);
                    }
                }
                read(&memory, address, bytes)
            },
            true,
        );
        assert!(matches!(observation, Ok(Observation::Loading)));
    }

    #[test]
    fn rejects_invalid_player_and_unreadable_memory() {
        let mut memory = fixture();
        put_word(&mut memory, PLAYER + PLAYER_INDEX, MAX_PLAYERS as u32);
        assert!(matches!(
            observe_fixture(IMAGE, |address, bytes| read(&memory, address, bytes)),
            Ok(Observation::Loading)
        ));
        memory.remove(&(IMAGE + GAME_LOGIC));
        assert!(observe_fixture(IMAGE, |address, bytes| read(&memory, address, bytes)).is_err());
    }
}
