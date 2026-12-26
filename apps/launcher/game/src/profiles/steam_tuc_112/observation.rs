//! Readable game state for the Steam TUC 1.12 image selected by its full file hash.

use crate::{
    memory::{checked_address, read_value, valid_pointer},
    model::{AllyUnits, EnemyUnits, LocalMatch, MatchUnits, Observation},
};
use std::io;

use super::{
    credits,
    players::{self, MAX_PLAYERS, PLAYER_INDEX, PLAYER_TEAM, PlayerEntry},
    units,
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
// Steam TUC 1.12 sets this before opening the replay stream (RVA 0x264cb0).
// Its frame dispatcher (RVA 0x2655ca) distinguishes recording from playback.
const REPLAY_MANAGER: usize = 0x8e8160;
const REPLAY_MODE: usize = 0x24;
const RECORDING: u32 = 0;
const PLAYBACK: u32 = 1;
const IDLE: u32 = 2;
pub(super) const PLAYER_CONTEXT: usize = 0x8ede2c;
const MAP_PATH: usize = 0x98;
pub(super) const LOCAL_PLAYER: usize = 0x28;
const MAX_PATH_BYTES: usize = 260;
const PAGE_BYTES: usize = 4096;

/// Match identity only, also used to recheck the session before an action.
pub(super) enum MatchState {
    Menu,
    Loading,
    InMatch(LocalMatch),
}

pub fn observe(
    image_base: usize,
    mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
) -> io::Result<Observation> {
    let player = match observe_once(image_base, &mut read)? {
        MatchState::Menu => return Ok(Observation::Menu),
        MatchState::Loading => return Ok(Observation::Loading),
        MatchState::InMatch(player) => player,
    };
    let credits = credits::read_balance(&mut read, image_base, player.player, player.player_id);
    let color = players::read_color(&mut read, player.player);
    let faction = players::read_faction(&mut read, player.player);
    let power = players::read_power(&mut read, player.player);
    let protocol_points = players::read_protocol_points(&mut read, player.player);
    let protocols = players::read_protocols(&mut read, player.player);
    let selectable_protocols =
        (read_value(&mut read, player.game_logic, super::capabilities::GAME_MODE).ok()
            == Some(super::capabilities::SKIRMISH)
            && super::capabilities::stream_available(&mut read, image_base))
        .then(|| {
            players::selectable_protocols(
                &mut read,
                player.player,
                faction,
                protocol_points,
                protocols.as_deref(),
            )
        })
        .flatten();
    let units = read_match_units(&mut read, image_base, &player);
    match observe_once(image_base, &mut read)? {
        MatchState::InMatch(latest) if latest == player => Ok(Observation::InMatch {
            player,
            color,
            faction,
            credits,
            power,
            protocol_points,
            protocols,
            selectable_protocols,
            units,
        }),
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
        player.player_id,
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
                faction: players::read_faction(read, ally.address),
                credits: credits::read_balance(read, image_base, ally.address, ally.id),
                power: players::read_power(read, ally.address),
                protocol_points: players::read_protocol_points(read, ally.address),
                protocols: players::read_protocols(read, ally.address),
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
                    faction: players::read_faction(read, enemy.address),
                    unit_count: sample.unit_count,
                    units: sample.units,
                    structures: sample.structures,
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
) -> io::Result<MatchState> {
    let game_logic = read_value(read, image_base, GAME_LOGIC)? as usize;
    let script_engine = read_value(read, image_base, SCRIPT_ENGINE)? as usize;
    let context = read_value(read, image_base, PLAYER_CONTEXT)? as usize;
    if game_logic == 0 && script_engine == 0 {
        return Ok(MatchState::Menu);
    }
    if game_logic < 0x10000 || script_engine < 0x10000 || context < 0x10000 {
        return Ok(MatchState::Loading);
    }

    // A replay can expose the original player and base before switching to the
    // observer. Keep it outside the live session, including command rechecks.
    let manager = read_value(read, image_base, REPLAY_MANAGER)?;
    if !valid_pointer(manager) {
        return Ok(MatchState::Loading);
    }
    match read_value(read, manager as usize, REPLAY_MODE)? {
        PLAYBACK => return Ok(MatchState::Menu),
        RECORDING | IDLE => {}
        _ => return Ok(MatchState::Loading),
    }

    let path = read_value(read, game_logic, MAP_PATH)? as usize;
    let player = read_value(read, context, LOCAL_PLAYER)? as usize;
    if path < 0x10000 || player < 0x10000 {
        return Ok(MatchState::Loading);
    }

    let player_id = read_value(read, player, PLAYER_INDEX)?;
    let team = read_value(read, player, PLAYER_TEAM)? as usize;
    if player_id as usize >= MAX_PLAYERS || team < 0x10000 {
        return Ok(MatchState::Loading);
    }

    let Some(map_path) = read_map_path(read, path)? else {
        return Ok(MatchState::Loading);
    };
    Ok(MatchState::InMatch(LocalMatch {
        player_id,
        game_logic,
        script_engine,
        context,
        player,
        team,
        map_path,
    }))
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

#[cfg(test)]
pub(super) mod tests {
    use std::collections::BTreeMap;

    use super::*;

    pub const IMAGE: usize = 0x500000;
    const WORLD: usize = 0x1100000;
    const CONTEXT: usize = 0x1300000;
    const PLAYER: usize = 0x1400000;
    const PATH: usize = 0x1500ffe;
    const MANAGER: usize = 0x1800000;

    pub fn put_word(memory: &mut BTreeMap<usize, u8>, address: usize, value: u32) {
        memory.extend((address..).zip(value.to_le_bytes()));
    }

    pub fn fixture() -> BTreeMap<usize, u8> {
        let mut memory = BTreeMap::new();
        for (address, value) in [
            (IMAGE + GAME_LOGIC, WORLD as u32),
            (IMAGE + SCRIPT_ENGINE, 0x1200000),
            (IMAGE + PLAYER_CONTEXT, CONTEXT as u32),
            (IMAGE + REPLAY_MANAGER, MANAGER as u32),
            (MANAGER + REPLAY_MODE, IDLE),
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

    pub fn read(memory: &BTreeMap<usize, u8>, address: usize, bytes: &mut [u8]) -> io::Result<()> {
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
        let state = observe_once(IMAGE, &mut |address, bytes| read(&memory, address, bytes));
        assert!(matches!(
            state,
            Ok(MatchState::InMatch(player)) if player.player_id == 0
        ));

        put_word(&mut memory, IMAGE + GAME_LOGIC, 0);
        put_word(&mut memory, IMAGE + SCRIPT_ENGINE, 0);
        assert!(matches!(
            observe(IMAGE, |address, bytes| read(&memory, address, bytes)),
            Ok(Observation::Menu)
        ));
    }

    #[test]
    fn playback_never_joins_as_the_original_player_or_the_observer() {
        let mut memory = fixture();
        let sample = |memory: &BTreeMap<usize, u8>| {
            observe(IMAGE, |address, bytes| read(memory, address, bytes)).unwrap()
        };
        put_word(&mut memory, PLAYER + PLAYER_INDEX, 2);
        put_word(&mut memory, MANAGER + REPLAY_MODE, RECORDING);
        assert!(matches!(sample(&memory), Observation::InMatch { .. }));

        put_word(&mut memory, MANAGER + REPLAY_MODE, PLAYBACK);
        assert!(matches!(sample(&memory), Observation::Menu));
        put_word(&mut memory, PLAYER + PLAYER_INDEX, 5);
        assert!(matches!(sample(&memory), Observation::Menu));

        // The same map and player are valid immediately in a new live game.
        put_word(&mut memory, PLAYER + PLAYER_INDEX, 2);
        put_word(&mut memory, MANAGER + REPLAY_MODE, RECORDING);
        assert!(matches!(sample(&memory), Observation::InMatch { .. }));
    }

    #[test]
    fn playback_starting_during_a_scan_discards_the_sample() {
        let mut memory = fixture();
        let mut reads = 0;
        let sample = observe(IMAGE, |address, bytes| {
            if address == MANAGER + REPLAY_MODE {
                reads += 1;
                if reads == 2 {
                    put_word(&mut memory, address, PLAYBACK);
                }
            }
            read(&memory, address, bytes)
        });
        assert!(matches!(sample, Ok(Observation::Loading)));
    }

    #[test]
    fn unknown_or_unreadable_replay_state_cannot_start_a_match() {
        let mut memory = fixture();
        put_word(&mut memory, MANAGER + REPLAY_MODE, u32::MAX);
        assert!(matches!(
            observe(IMAGE, |a, b| read(&memory, a, b)),
            Ok(Observation::Loading)
        ));
        memory.remove(&(MANAGER + REPLAY_MODE));
        assert!(observe(IMAGE, |a, b| read(&memory, a, b)).is_err());
        put_word(&mut memory, IMAGE + REPLAY_MANAGER, 0);
        assert!(matches!(
            observe(IMAGE, |a, b| read(&memory, a, b)),
            Ok(Observation::Loading)
        ));
    }

    #[test]
    fn distinguishes_failed_and_empty_unit_scans_in_a_stable_match() {
        use super::super::layout::THING_LIST;

        let mut memory = fixture();
        assert!(matches!(
            observe(IMAGE, |address, bytes| read(&memory, address, bytes)),
            Ok(Observation::InMatch { player, units: Err(_), .. }) if player.player_id == 0
        ));
        put_word(&mut memory, WORLD + THING_LIST, 0);
        put_word(&mut memory, WORLD + THING_LIST + 4, 0);
        assert!(matches!(
            observe(IMAGE, |address, bytes| read(&memory, address, bytes)),
            Ok(Observation::InMatch { units: Ok(units), .. }) if units.local.unit_count == 0
        ));
    }

    #[test]
    fn rejects_a_match_that_changes_between_reads() {
        let mut memory = fixture();
        let mut world_reads = 0;
        let observation = observe(IMAGE, |address, bytes| {
            if address == IMAGE + GAME_LOGIC {
                world_reads += 1;
                if world_reads == 2 {
                    put_word(&mut memory, PLAYER + PLAYER_INDEX, 3);
                }
            }
            read(&memory, address, bytes)
        });
        assert!(matches!(observation, Ok(Observation::Loading)));
    }

    #[test]
    fn rejects_invalid_player_and_unreadable_memory() {
        let mut memory = fixture();
        put_word(&mut memory, PLAYER + PLAYER_INDEX, MAX_PLAYERS as u32);
        assert!(matches!(
            observe(IMAGE, |address, bytes| read(&memory, address, bytes)),
            Ok(Observation::Loading)
        ));
        memory.remove(&(IMAGE + GAME_LOGIC));
        assert!(observe(IMAGE, |address, bytes| read(&memory, address, bytes)).is_err());
    }
}
