//! A plan is a bounded sequence of the same typed orders used individually.
//! Collect all handles from one object traversal and validate every step
//! before publishing anything. No client can supply message IDs or addresses.
use super::{player_commands::MESSAGE_WORDS, *};
use crate::RouteMode;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Batch {
    mode: u32,
    count: usize,
    // actor address, ID, six ordinary validation arguments, player message
    pub data: [[u32; STEP_WORDS]; ROUTE_LIMIT],
}

impl Batch {
    fn new(mode: RouteMode) -> Self {
        Self {
            mode: match mode {
                RouteMode::Waypoints => 1,
                RouteMode::Patrol | RouteMode::Plan => 2,
            },
            ..Self::default()
        }
    }

    fn push(&mut self, address: u32, id: u32, kind: u32, args: [u32; 6]) -> Result<(), InputError> {
        let slot = self
            .data
            .get_mut(self.count)
            .ok_or(InputError::CommandRejected)?;
        let [a, b, c, d, e, f] = args;
        // The batch writer has just two argument forms, position and object ID.
        if !(kind == ATTACK
            || (kind == MOVE
                && matches!(
                    d,
                    0 | ATTACK_MOVE | ASSAULT_MOVE | FORCE_MOVE | REVERSE_MOVE
                )))
        {
            return Err(InputError::CommandRejected);
        }
        let message = player_commands::encode(id, kind, args)?;
        *slot = [address, id, a, b, c, d, e, f, message[0]];
        self.count += 1;
        Ok(())
    }

    pub fn header(&self) -> [u32; MESSAGE_WORDS] {
        let mut result = [0; MESSAGE_WORDS];
        result[2] = self.mode;
        result[3] = self.count as u32;
        result
    }
}

pub(super) fn prepare(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    expected: &LocalMatch,
    profile: &Profile,
    leader: u32,
    mode: RouteMode,
    steps: Vec<(u32, UnitOrder)>,
) -> Result<Batch, InputError> {
    use InputError::*;
    if !(1..ROUTE_LIMIT).contains(&steps.len())
        || steps[0].0 != leader
        || steps.iter().any(|(id, order)| {
            matches!(*id, 0 | u32::MAX)
                || (*id != leader && mode != RouteMode::Plan)
                || !matches!(
                    order,
                    UnitOrder::MoveTo(_)
                        | UnitOrder::TacticalMove { .. }
                        | UnitOrder::Attack { .. }
                )
                || (mode == RouteMode::Patrol && matches!(order, UnitOrder::Attack { .. }))
        })
    {
        return Err(CommandRejected);
    }
    if read_value(read, expected.player, PLAYER_ORDER_MODE).ok() != Some(0) {
        return Err(InputBusy);
    }
    let mut objects = HashMap::new();
    units::visit_things(read, base, expected.game_logic, |_, address, thing| {
        objects.insert(word(thing, OBJECT_ID), address);
        Ok(())
    })
    .map_err(|_| InputUnavailable)?;
    let mut batch = Batch::new(mode);
    let mut origin = None;
    for (id, order) in steps {
        let address = *objects.get(&id).ok_or(UnitUnavailable)?;
        let mut thing = [0; THING_BYTES];
        read(address as usize, &mut thing).map_err(|_| UnitUnavailable)?;
        if word(&thing, 0) != profile.thing_vtable
            || word(&thing, OBJECT_ID) != id
            || word(&thing, OWNER) as usize != expected.player
            || units::containment(&thing).is_some()
        {
            return Err(UnitUnavailable);
        }
        let target = if let UnitOrder::Attack { target_id, .. } = &order {
            objects.get(target_id).copied()
        } else {
            None
        };
        let actor = encoding::Actor {
            address,
            thing: &thing,
            expected,
            target,
            planned: true,
        };
        let (kind, args) = encoding::encode(read, base, &actor, profile, Order::Unit(order))?;
        batch.push(address, id, kind, args)?;
        if mode == RouteMode::Patrol && origin.is_none() {
            let position = units::position(&thing);
            if !position.iter().all(|v| v.is_finite() && v.abs() <= 65_536.) {
                return Err(TargetUnavailable);
            }
            let [x, y, z] = position.map(f32::to_bits);
            origin = Some((address, id, [x, y, z, 0, 0, 0]));
        }
    }
    if let Some((address, id, position)) = origin {
        batch.push(address, id, MOVE, position)?;
    }
    Ok(batch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_header_and_slots_match_the_typed_callback_layout() {
        let mut batch = Batch::new(RouteMode::Plan);
        batch
            .push(1000, 42, MOVE, [10, 20, 30, ATTACK_MOVE, 0, 0])
            .unwrap();
        batch
            .push(2000, 43, ATTACK, [3000, 4000, 44, 5000, 0, 100])
            .unwrap();
        assert_eq!(&batch.header()[..5], &[0, 0, 2, 2, 0]);
        assert_eq!(
            batch.data[0],
            [1000, 42, 10, 20, 30, ATTACK_MOVE, 0, 0, 533]
        );
        assert_eq!(batch.data[1], [2000, 43, 3000, 4000, 44, 5000, 0, 100, 525]);
        assert!(batch.push(1000, 42, MOVE, [0, 0, 0, STOP, 0, 0]).is_err());
        assert!(batch.push(1000, 42, RALLY, [0; 6]).is_err());
        assert_eq!(batch.header()[3], 2);
        assert_eq!(Batch::new(RouteMode::Waypoints).header()[2], 1);
        let mut patrol = Batch::new(RouteMode::Patrol);
        for _ in 0..ROUTE_LIMIT {
            patrol.push(1000, 42, MOVE, [0; 6]).unwrap();
        }
        assert_eq!(&patrol.header()[..5], &[0, 0, 2, 32, 0]);
        assert!(patrol.push(1000, 42, MOVE, [0; 6]).is_err());
    }
}
