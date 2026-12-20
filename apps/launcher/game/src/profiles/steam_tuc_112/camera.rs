//! Local tactical view of the hash-verified Steam TUC 1.12 build.

use super::{
    capabilities::{GAME_MODE, SKIRMISH},
    observation,
};
use crate::{
    memory::{checked_address, read_value, valid_pointer, word},
    model::{InputError, LocalMatch, Observation},
};
use std::{
    io,
    thread::sleep,
    time::{Duration, Instant},
};

// The tactical bookmark command reads this view through slot 0x128.
// The XY pair is independent of the camera's ground height, pitch and zoom.
const VIEW: usize = 0x8e0954;
const VIEW_VTABLE: usize = 0x812808;
const BOOKMARK: usize = 0x164ef0;
const CENTER: usize = 0x0c;
const PROJECTED_CENTER: usize = 0x104;
const LIMITS: usize = 0x2644;
const FOLLOW_TARGET: usize = 0x5c;
const SCRIPTED_MOVE: usize = 0x2594;
// A still view can skip rebuilding its transform. The view update at RVA
// 0x22a801 checks this flag even with no active camera animation.
const CONTINUOUS_UPDATE: usize = 0x4b9;
const MAX_EXTENT: f32 = 16384.0 * 10.0; // see terrain::read_heights

fn view_address(
    base: usize,
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
) -> io::Result<usize> {
    let view = read_value(read, base, VIEW)?;
    if !valid_pointer(view)
        || read_value(read, view as usize, 0)? as usize != base + VIEW_VTABLE
        || read_value(read, base + VIEW_VTABLE, 0x128)? as usize != base + BOOKMARK
    {
        return Err(io::Error::other("unrecognized tactical view"));
    }
    checked_address(view as usize, LIMITS + 16)?;
    Ok(view as usize)
}

fn point(bytes: &[u8]) -> [f32; 2] {
    [0, 4].map(|offset| f32::from_bits(word(bytes, offset)))
}

fn near(a: [f32; 2], b: [f32; 2]) -> bool {
    (a[0] - b[0]).abs() < 0.5 && (a[1] - b[1]).abs() < 0.5
}

fn bounded_center(target: [f32; 2], limits: &[u8; 16]) -> Result<[f32; 2], InputError> {
    let min = point(limits);
    let max = point(&limits[8..]);
    let mut center = target;
    for i in 0..2 {
        if ![target[i], min[i], max[i]]
            .into_iter()
            .all(|v| (0.0..=MAX_EXTENT).contains(&v))
            || min[i] >= max[i]
        {
            return Err(InputError::CommandUnavailable);
        }
        center[i] = target[i].clamp(min[i], max[i]);
    }
    Ok(center)
}

pub(crate) fn focus(
    base: usize,
    expected: &LocalMatch,
    target: [f32; 2],
    active: impl Fn() -> bool,
    mut read: impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    mut write: impl FnMut(usize, &[u8]) -> io::Result<()>,
) -> Result<(), InputError> {
    use InputError::*;
    let check = |read: &mut _| {
        if !matches!(
            observation::observe_once(base, read),
            Ok(Observation::InMatch { player, .. }) if &player == expected
        ) {
            return Err(MatchChanged);
        }
        match read_value(read, expected.game_logic, GAME_MODE) {
            Ok(SKIRMISH) => view_address(base, read).map_err(|_| CommandUnavailable),
            Ok(_) => Err(CommandUnsupportedMatch),
            Err(_) => Err(InputUnavailable),
        }
    };
    if !active() {
        return Err(MatchChanged);
    }
    let view = check(&mut read)?;
    // Do not take control of a camera tethered to an object or playing a cutscene.
    for field in [FOLLOW_TARGET, SCRIPTED_MOVE] {
        if read_value(&mut read, view, field).map_err(|_| CommandUnavailable)? != 0 {
            return Err(InputBusy);
        }
    }
    let mut limits = [0; 16];
    read(view + LIMITS, &mut limits).map_err(|_| CommandUnavailable)?;
    let center = bounded_center(target, &limits)?;
    if check(&mut read)? != view || !active() {
        return Err(MatchChanged);
    }
    write(view + CENTER, center.map(f32::to_le_bytes).as_flattened())
        .map_err(|_| CommandUnavailable)?;
    let started = Instant::now();
    let wait_for_projection = |read: &mut dyn FnMut(usize, &mut [u8]) -> io::Result<()>,
                               deadline_ms| {
        loop {
            if !active() {
                return Err(MatchChanged);
            }
            let mut position = [0; 8];
            read(view + PROJECTED_CENTER, &mut position).map_err(|_| CommandUnconfirmed)?;
            if near(center, point(&position)) {
                return Ok(true);
            }
            if started.elapsed() >= Duration::from_millis(deadline_ms) {
                return Ok(false);
            }
            sleep(Duration::from_millis(4));
        }
    };
    // Give one ordinary frame a chance to update the view. Never reapply the
    // coordinates if the player starts moving the camera in the meantime.
    let updated = wait_for_projection(&mut read, 36)?;
    if check(&mut read)? != view || !active() {
        return Err(MatchChanged);
    }
    if updated {
        return Ok(());
    }
    let mut position = [0; 8];
    read(view + CENTER, &mut position).map_err(|_| CommandUnconfirmed)?;
    if !near(center, point(&position))
        || read_value(&mut read, view, FOLLOW_TARGET).ok() != Some(0)
        || read_value(&mut read, view, SCRIPTED_MOVE).ok() != Some(0)
    {
        return Err(CommandUnconfirmed);
    }
    let mut flag = [0];
    read(view + CONTINUOUS_UPDATE, &mut flag).map_err(|_| CommandUnconfirmed)?;
    if flag == [0] {
        write(view + CONTINUOUS_UPDATE, &[1]).map_err(|_| CommandUnconfirmed)?;
    }
    let result = wait_for_projection(&mut read, 160);
    // Also release our refresh request on timeout or client cancellation.
    // Never clear an existing flag, a newly acquired tether or a different view.
    if check(&mut read)? != view {
        return Err(MatchChanged);
    }
    if flag == [0] && read_value(&mut read, view, FOLLOW_TARGET).ok() == Some(0) {
        write(view + CONTINUOUS_UPDATE, &[0]).map_err(|_| CommandUnconfirmed)?;
    }
    result?.then_some(()).ok_or(CommandUnconfirmed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use observation::tests::{IMAGE, fixture, put_word, read};
    use std::{cell::Cell, collections::BTreeMap};

    const CAMERA: usize = 0x1700000;

    fn scene() -> (BTreeMap<usize, u8>, LocalMatch) {
        let mut memory = fixture();
        let Observation::InMatch { player, .. } =
            observation::observe_once(IMAGE, &mut |a, bytes| read(&memory, a, bytes)).unwrap()
        else {
            panic!("missing local player")
        };
        for (address, value) in [
            (player.game_logic + GAME_MODE, SKIRMISH),
            (IMAGE + VIEW, CAMERA as u32),
            (CAMERA, (IMAGE + VIEW_VTABLE) as u32),
            (IMAGE + VIEW_VTABLE + 0x128, (IMAGE + BOOKMARK) as u32),
            (CAMERA + FOLLOW_TARGET, 0),
            (CAMERA + SCRIPTED_MOVE, 0),
        ] {
            put_word(&mut memory, address, value);
        }
        for (i, v) in [300_f32, 300., 5000., 3500.].into_iter().enumerate() {
            put_word(&mut memory, CAMERA + LIMITS + 4 * i, v.to_bits());
        }
        (memory, player)
    }

    #[test]
    fn clamps_edges_and_waits_for_the_view_to_refresh() {
        let (memory, player) = scene();
        let mut samples = 0;
        let mut writes = vec![];
        focus(
            IMAGE,
            &player,
            [0., 3800.],
            || true,
            |a, bytes| {
                if a == CAMERA + PROJECTED_CENTER {
                    samples += 1;
                    let p = if samples == 1 {
                        [800_f32, 1200.]
                    } else {
                        [300., 3500.]
                    };
                    bytes.copy_from_slice(p.map(f32::to_le_bytes).as_flattened());
                    return Ok(());
                }
                read(&memory, a, bytes)
            },
            |a, bytes| {
                writes.push((a, bytes.to_vec()));
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(samples, 2);
        assert_eq!(
            writes,
            [(
                CAMERA + CENTER,
                [300_f32, 3500.]
                    .map(f32::to_le_bytes)
                    .as_flattened()
                    .to_vec()
            )]
        );
    }

    #[test]
    fn refreshes_an_idle_camera_and_releases_only_its_own_flag() {
        let (memory, player) = scene();
        for (original, cancel) in [(0, false), (0, true), (1, false)] {
            let mut flags = vec![];
            let mut centers = 0;
            let refreshed = Cell::new(false);
            let target = [720_f32, 920.];
            let result = focus(
                IMAGE,
                &player,
                target,
                || !cancel || !refreshed.get(),
                |a, bytes| {
                    match a.saturating_sub(CAMERA) {
                        PROJECTED_CENTER if !refreshed.get() => bytes.fill(0),
                        PROJECTED_CENTER | CENTER => {
                            bytes.copy_from_slice(target.map(f32::to_le_bytes).as_flattened())
                        }
                        CONTINUOUS_UPDATE => {
                            bytes[0] = original;
                            refreshed.set(original == 1);
                        }
                        _ => return read(&memory, a, bytes),
                    }
                    Ok(())
                },
                |a, bytes| {
                    match a - CAMERA {
                        CENTER => centers += 1,
                        CONTINUOUS_UPDATE => {
                            flags.extend_from_slice(bytes);
                            refreshed.set(true);
                        }
                        _ => panic!("unexpected camera write"),
                    }
                    Ok(())
                },
            );
            if cancel {
                assert!(matches!(result, Err(InputError::MatchChanged)));
            } else {
                result.unwrap();
            }
            assert_eq!(centers, 1);
            assert_eq!(flags, if original == 1 { vec![] } else { vec![1, 0] });
        }
    }

    #[test]
    fn refuses_invalid_or_inactive_views_before_any_write() {
        let (memory, player) = scene();
        let attempt = |data: &BTreeMap<usize, u8>, target, remaining| {
            let checks = Cell::new(0);
            focus(
                IMAGE,
                &player,
                target,
                || {
                    checks.set(checks.get() + 1);
                    checks.get() <= remaining
                },
                |a, bytes| read(data, a, bytes),
                |_, _| panic!("must not write"),
            )
        };
        let p = [800., 900.];
        assert!(matches!(
            attempt(&memory, p, 1),
            Err(InputError::MatchChanged)
        ));
        assert!(attempt(&memory, [f32::NAN, 0.], 2).is_err());
        for (offset, bad) in [
            (player.game_logic + GAME_MODE, 9),
            (IMAGE + VIEW, 0),
            (CAMERA, 0),
            (IMAGE + VIEW_VTABLE + 0x128, 0),
            (CAMERA + LIMITS, f32::INFINITY.to_bits()),
            (CAMERA + LIMITS + 8, 0),
            (CAMERA + FOLLOW_TARGET, 7),
            (CAMERA + SCRIPTED_MOVE, 1),
        ] {
            let mut data = memory.clone();
            put_word(&mut data, offset, bad);
            assert!(attempt(&data, p, 2).is_err());
        }
    }
}
