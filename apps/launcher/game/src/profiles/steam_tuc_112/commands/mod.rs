mod attack;
mod callback;
mod encoding;
mod player_commands;
mod profile;
mod protocol;
mod route;
mod selection;

use super::{
    capabilities as unit_orders,
    layout::{OBJECT_ID, OWNER, THING_BYTES},
    observation as steam, units,
};
use crate::{
    memory::{read_value, word},
    model::{InputError, LocalMatch, ProductionOrder, UnitOrder},
    platform::windows::process::{OwnedHandle, write_memory},
};
use callback::words;
use profile::{GAME_FRAME, Profile, TICK_SLOT_OFFSET};
use protocol::*;
use std::{
    io,
    thread::sleep,
    time::{Duration, Instant},
};
use windows_sys::Win32::System::SystemInformation::GetTickCount;

pub(crate) enum Order {
    Unit(UnitOrder),
    Production(ProductionOrder),
    SelectProtocol(u32),
}

fn valid_members(leader: u32, members: &[u32]) -> bool {
    !matches!(leader, 0 | u32::MAX)
        && (1..=MAX_FOLLOWERS).contains(&members.len())
        && members.iter().enumerate().all(|(i, id)| {
            !matches!(*id, 0 | u32::MAX) && *id != leader && !members[..i].contains(id)
        })
}

pub(crate) fn dispatch(
    process: &OwnedHandle,
    base: usize,
    mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    expected: &LocalMatch,
    object_id: u32,
    order: Order,
    active: impl Fn() -> bool,
) -> Result<(), InputError> {
    let check_match = |read: &mut _| {
        if !active()
            || !matches!(steam::observe_once(base, read), Ok(steam::MatchState::InMatch(player)) if &player == expected)
        {
            return Err(InputError::MatchChanged);
        }
        match read_value(read, expected.game_logic, unit_orders::GAME_MODE) {
            Ok(unit_orders::SKIRMISH) if unit_orders::stream_available(read, base) => Ok(()),
            Ok(unit_orders::SKIRMISH) => Err(InputError::CommandUnavailable),
            Ok(_) => Err(InputError::CommandUnsupportedMatch),
            Err(_) => Err(InputError::InputUnavailable),
        }
    };
    check_match(&mut read)?;
    let profile = Profile::read(base, &mut read).map_err(|_| InputError::CommandUnavailable)?;
    if read_value(&mut read, expected.game_logic, 0).ok()
        != Some((profile.slot - TICK_SLOT_OFFSET) as u32)
    {
        return Err(InputError::CommandUnavailable);
    }
    let mut followers = [0; MAX_FOLLOWERS];
    let mut batch = route::Batch::default();
    if let Order::Unit(UnitOrder::Formation { members, .. }) = &order {
        if !valid_members(object_id, members) {
            return Err(InputError::CommandRejected);
        }
        followers[..members.len()].copy_from_slice(members);
    }
    let (address, action, args) = if let Order::SelectProtocol(id) = order {
        // Player orders have no unit, producer or selection. Validate against
        // current game data independently of the previously published snapshot.
        let player = expected.player;
        let faction = super::players::read_faction(&mut read, player);
        let points = super::players::read_protocol_points(&mut read, player);
        let owned = super::players::read_protocols(&mut read, player);
        if object_id != 0
            || !super::players::selectable_protocols(
                &mut read,
                player,
                faction,
                points,
                owned.as_deref(),
            )
            .is_some_and(|choices| choices.contains(&id))
        {
            return Err(InputError::CommandRejected);
        }
        (0, SELECT_PROTOCOL, [id, points.unwrap_or(0), 0, 0, 0, 0])
    } else if let Order::Unit(order @ (UnitOrder::Route { .. } | UnitOrder::Group { .. })) = order {
        batch = route::prepare(&mut read, base, expected, &profile, object_id, order)?;
        (0, BATCH, [0; 6])
    } else {
        let mut object = None;
        let target_id = match &order {
            Order::Unit(UnitOrder::Attack { target_id, .. }) => Some(*target_id),
            Order::Unit(UnitOrder::UseAbility {
                id,
                target: crate::AbilityTarget::Unit(target_id),
            }) if id == "kamikaze" => Some(*target_id),
            _ => None,
        };
        let mut target = None;
        units::visit_things(&mut read, base, expected.game_logic, |_, address, thing| {
            let id = word(thing, OBJECT_ID);
            if id == object_id && word(thing, OWNER) as usize == expected.player {
                object = Some(address);
            }
            if Some(id) == target_id {
                target = Some(address);
            }
            Ok(())
        })
        .map_err(|_| InputError::InputUnavailable)?;
        let address = object.ok_or(InputError::UnitUnavailable)?;
        let mut thing = [0; THING_BYTES];
        read(address as usize, &mut thing).map_err(|_| InputError::UnitUnavailable)?;
        if word(&thing, 0) != profile.thing_vtable
            || word(&thing, OBJECT_ID) != object_id
            || word(&thing, OWNER) as usize != expected.player
        {
            return Err(InputError::UnitUnavailable);
        }
        if matches!(&order, Order::Unit(_)) && units::containment(&thing).is_some() {
            return Err(InputError::CommandRejected);
        }
        let actor = encoding::Actor {
            address,
            thing: &thing,
            expected,
            target,
            batched: false,
        };
        let (action, args) = encoding::encode(&mut read, base, &actor, &profile, order)?;
        (address, action, args)
    };
    let message = if action == BATCH {
        batch.message()
    } else {
        player_commands::encode(object_id, action, args)?
    };
    let selection = if message[0] == player_commands::STANCE_MESSAGE {
        Vec::new()
    } else {
        selection::capture(&mut read, expected.player, action)?
    };
    check_match(&mut read)?;
    let frame = read_value(&mut read, expected.game_logic, GAME_FRAME)
        .map_err(|_| InputError::CommandUnavailable)?;
    let record = profile
        .record(process)
        .map_err(|_| InputError::CommandUnavailable)?;
    match read_value(&mut read, record, 0).map_err(|_| InputError::CommandUnavailable)? {
        IDLE | ACCEPTED | REJECTED | EXPIRED | BUSY => {}
        READY | RUNNING => return Err(InputError::InputBusy),
        _ => return Err(InputError::CommandUnavailable),
    }
    check_match(&mut read)?;
    write_memory(
        process,
        record + callback::MESSAGE_OFFSET,
        &words(
            message
                .into_iter()
                .chain(batch.header())
                .chain(batch.data.into_iter().flatten())
                .chain(followers)
                .chain(selection),
        ),
    )
    .map_err(|_| InputError::CommandUnavailable)?;
    write_memory(
        process,
        record + 4,
        &words(
            [
                unsafe { GetTickCount() }.wrapping_add(EXPIRY_MS),
                expected.game_logic as u32,
                expected.player as u32,
                address,
                object_id,
                frame,
                action,
            ]
            .into_iter()
            .chain(args),
        ),
    )
    .map_err(|_| InputError::CommandUnavailable)?;
    write_memory(process, record, &READY.to_le_bytes())
        .map_err(|_| InputError::CommandUnconfirmed)?;

    let started = Instant::now();
    while active() && started.elapsed() < Duration::from_millis(u64::from(EXPIRY_MS) + 250) {
        match read_value(&mut read, record, 0) {
            Ok(ACCEPTED) => return Ok(()),
            Ok(BUSY) => return Err(InputError::InputBusy),
            Ok(REJECTED) => return Err(InputError::CommandRejected),
            Ok(READY | RUNNING) => sleep(Duration::from_millis(10)),
            _ => break,
        }
    }
    Err(InputError::CommandUnconfirmed)
}
