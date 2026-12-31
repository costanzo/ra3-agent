//! A route validates a sequence of orders. A group validates one order per
//! member with that member's own capabilities, but emits just one message.
//! Collect all handles from one object traversal and validate every step
//! before publishing anything. No client can supply message IDs or addresses.
use super::{player_commands::MESSAGE_WORDS, *};
use crate::{MoveMode, RouteMode};
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Batch {
    mode: u32,
    count: usize,
    shared: Option<[u32; MESSAGE_WORDS]>,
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

    fn group(leader: u32, members: &[u32], order: &UnitOrder) -> Result<Self, InputError> {
        if !valid_members(leader, members) {
            return Err(InputError::CommandRejected);
        }
        let shared = match order {
            UnitOrder::MoveTo(_)
            | UnitOrder::TacticalMove {
                mode: MoveMode::Attack,
                ..
            }
            | UnitOrder::Attack { .. }
            | UnitOrder::Stop
            | UnitOrder::Scatter => None,
            UnitOrder::SetStance(stance) => {
                Some(player_commands::group_stance(leader, members, *stance)?)
            }
            _ => return Err(InputError::CommandRejected),
        };
        Ok(Self {
            mode: GROUP_MODE,
            shared,
            ..Self::default()
        })
    }

    fn push(&mut self, address: u32, id: u32, kind: u32, args: [u32; 6]) -> Result<(), InputError> {
        let slot = self
            .data
            .get_mut(self.count)
            .ok_or(InputError::CommandRejected)?;
        let [a, b, c, d, e, f] = args;
        let supported = if self.mode == GROUP_MODE {
            kind == ATTACK
                || kind == SET_STANCE
                || (kind == MOVE && matches!(d, 0 | ATTACK_MOVE | STOP | SCATTER))
        } else {
            // The route writer has just two argument forms, position and object ID.
            kind == ATTACK
                || (kind == MOVE
                    && matches!(
                        d,
                        0 | ATTACK_MOVE | ASSAULT_MOVE | FORCE_MOVE | REVERSE_MOVE
                    ))
        };
        if !supported {
            return Err(InputError::CommandRejected);
        }
        let message = player_commands::encode(id, kind, args)?;
        if self.mode == GROUP_MODE {
            // Stance carries explicit IDs. The other messages operate on the
            // temporary selection and must be identical for all actors.
            let shared = self.shared.get_or_insert(message);
            if shared[0] != message[0] || (kind != SET_STANCE && shared != &message) {
                return Err(InputError::CommandRejected);
            }
        }
        *slot = [address, id, a, b, c, d, e, f, message[0]];
        self.count += 1;
        Ok(())
    }

    pub fn header(&self) -> [u32; 3] {
        [self.mode, self.count as u32, 0]
    }

    pub fn message(&self) -> [u32; MESSAGE_WORDS] {
        self.shared.unwrap_or([0; MESSAGE_WORDS])
    }
}

// The list must be validated all the way to its tail, even after every requested
// ID has been seen. Bound the temporary index by the order, not the battlefield.
fn step_objects(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    game_logic: usize,
    steps: &[(u32, UnitOrder)],
) -> io::Result<HashMap<u32, Option<u32>>> {
    let mut objects = HashMap::with_capacity(steps.len() * 2);
    for (id, order) in steps {
        objects.insert(*id, None);
        if let UnitOrder::Attack { target_id, .. } = order {
            objects.insert(*target_id, None);
        }
    }
    units::visit_things(read, base, game_logic, |_, address, thing| {
        if let Some(slot) = objects.get_mut(&word(thing, OBJECT_ID)) {
            *slot = Some(address);
        }
        Ok(())
    })?;
    Ok(objects)
}

pub(super) fn prepare(
    read: &mut impl FnMut(usize, &mut [u8]) -> io::Result<()>,
    base: usize,
    expected: &LocalMatch,
    profile: &Profile,
    leader: u32,
    order: UnitOrder,
) -> Result<Batch, InputError> {
    use InputError::*;
    let (mut batch, steps, patrol) = match order {
        UnitOrder::Group { members, order } => {
            let batch = Batch::group(leader, &members, &order)?;
            let steps = std::iter::once(leader)
                .chain(members)
                .map(|id| (id, (*order).clone()))
                .collect();
            (batch, steps, false)
        }
        UnitOrder::Route { mode, steps } => {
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
            (Batch::new(mode), steps, mode == RouteMode::Patrol)
        }
        _ => return Err(CommandRejected),
    };
    if read_value(read, expected.player, PLAYER_ORDER_MODE).ok() != Some(0) {
        return Err(InputBusy);
    }
    let objects =
        step_objects(read, base, expected.game_logic, &steps).map_err(|_| InputUnavailable)?;
    let locate = |id| objects.get(&id).copied().flatten();
    let mut origin = None;
    for (id, order) in steps {
        let address = locate(id).ok_or(UnitUnavailable)?;
        let mut thing = [0; THING_BYTES];
        read(address as usize, &mut thing).map_err(|_| UnitUnavailable)?;
        if word(&thing, 0) != profile.thing_vtable
            || word(&thing, OBJECT_ID) != id
            || word(&thing, OWNER) as usize != expected.player
            || units::containment(&thing).is_some()
            || (batch.mode == GROUP_MODE && !attack::alive(read, &thing))
        {
            return Err(UnitUnavailable);
        }
        let target = if let UnitOrder::Attack { target_id, .. } = &order {
            locate(*target_id)
        } else {
            None
        };
        let actor = encoding::Actor {
            address,
            thing: &thing,
            expected,
            target,
            batched: true,
        };
        let (kind, args) = encoding::encode(read, base, &actor, profile, Order::Unit(order))?;
        batch.push(address, id, kind, args)?;
        if patrol && origin.is_none() {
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
    use super::super::super::layout::*;
    use super::*;
    use crate::Stance;

    #[test]
    fn index_keeps_only_step_ids_but_still_checks_unrelated_tail() {
        let steps = [
            (42, UnitOrder::MoveTo([10., 20., 30.])),
            (
                42,
                UnitOrder::Attack {
                    player_id: 3,
                    target_id: 44,
                    building: false,
                },
            ),
            (77, UnitOrder::Stop),
        ];
        let addresses = [0x13000u32, 0x14000, 0x15000, 0x16000];
        let ids = [42u32, 44, 42, 99];
        let locate = |orders: &[(u32, UnitOrder)], bad_tail| {
            let mut visits = 0;
            let objects = step_objects(
                &mut |at, data| {
                    let mut put = |offset: usize, value: u32| {
                        data[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
                    };
                    if at == 0x12000 + THING_LIST {
                        put(0, addresses[0]);
                        put(4, addresses[3]);
                    } else {
                        let i = visits;
                        visits += 1;
                        assert_eq!(at, addresses[i] as usize);
                        put(0, THING_VTABLE_RVA as u32);
                        put(OBJECT_ID, ids[i]);
                        put(
                            PREVIOUS,
                            if i == 0 || (bad_tail && i == 3) {
                                0
                            } else {
                                addresses[i - 1]
                            },
                        );
                        put(NEXT, addresses.get(i + 1).copied().unwrap_or(0));
                    }
                    Ok(())
                },
                0,
                0x12000,
                orders,
            );
            assert_eq!(visits, addresses.len());
            objects
        };
        let objects = locate(&steps, false).unwrap();
        assert_eq!(objects.len(), 3);
        assert_eq!(objects[&42], Some(addresses[2]));
        assert_eq!(objects[&44], Some(addresses[1]));
        assert_eq!(objects[&77], None);
        // Both IDs have already been found when the final link fails.
        let error = locate(&steps[..2], true).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn only_unique_groups_and_supported_shared_orders_are_accepted() {
        let members: Vec<u32> = (2..=32).collect();
        for bad in [&[][..], &[0], &[u32::MAX], &[1], &[2, 2]] {
            assert!(Batch::group(1, bad, &UnitOrder::Stop).is_err());
        }
        assert!(Batch::group(0, &[1], &UnitOrder::Stop).is_err());
        assert!(Batch::group(1, &(2..=33).collect::<Vec<_>>(), &UnitOrder::Stop).is_err());
        for order in [
            UnitOrder::Move([0, 1]),
            UnitOrder::TacticalMove {
                mode: MoveMode::Assault,
                position: [0.; 3],
            },
            UnitOrder::TacticalMove {
                mode: MoveMode::Force,
                position: [0.; 3],
            },
            UnitOrder::TacticalMove {
                mode: MoveMode::Reverse,
                position: [0.; 3],
            },
            UnitOrder::SetMode { alternate: true },
            UnitOrder::Route {
                mode: RouteMode::Plan,
                steps: vec![],
            },
            UnitOrder::Group {
                members: vec![4],
                order: Box::new(UnitOrder::Stop),
            },
        ] {
            assert!(Batch::group(1, &members, &order).is_err());
        }
        let mut batch =
            Batch::group(1, &members, &UnitOrder::SetStance(Stance::HoldGround)).unwrap();
        for id in 1..=32 {
            batch
                .push(1000 + id, id, SET_STANCE, [2, 0, 0, 0, 0, 0])
                .unwrap();
        }
        let message = batch.message();
        assert_eq!(batch.header(), [GROUP_MODE, 32, 0]);
        assert_eq!(&message[..10], &[558, 34, 0, 2, 0, 0, 0, 32, 0, 0]);
        for (i, actor) in message[10..].chunks_exact(4).enumerate() {
            assert_eq!(actor, [4, i as u32 + 1, 0, 0]);
        }
    }

    #[test]
    fn shared_attack_keeps_individual_weapon_limits_for_the_same_target() {
        let order = UnitOrder::Attack {
            player_id: 3,
            target_id: 44,
            building: false,
        };
        let mut batch = Batch::group(42, &[43], &order).unwrap();
        batch
            .push(1000, 42, ATTACK, [3000, 4000, 44, 5000, 0, 100])
            .unwrap();
        assert!(
            batch
                .push(2000, 43, ATTACK, [3000, 4000, 45, 5000, 0, 200])
                .is_err()
        );
        batch
            .push(2000, 43, ATTACK, [3000, 4000, 44, 5000, 0, 200])
            .unwrap();
        assert_eq!(&batch.message()[..6], &[525, 1, 4, 44, 0, 0]);
        assert_eq!(batch.header(), [GROUP_MODE, 2, 0]);
        assert_eq!(batch.data[0][7], 100);
        assert_eq!(batch.data[1][7], 200);
    }

    #[test]
    fn movement_and_stance_check_every_actor_before_a_group_order_can_be_published() {
        const FIRST: usize = 0x13000;
        const LAST: usize = 0x14000;
        const BODY_A: usize = 0x15000;
        const BODY_B: usize = 0x16000;
        let local = LocalMatch {
            player_id: 1,
            player: 0x10000,
            context: 0,
            game_logic: 0x12000,
            script_engine: 0,
            team: 0,
            map_path: vec![],
        };
        let profile = Profile {
            thing_vtable: THING_VTABLE_RVA as u32,
            move_function: 5,
            ..Profile::default()
        };
        let prepare_group = |order, changes: &[(usize, u32)]| {
            let mut memory = vec![0u8; 0x1b000];
            let mut put =
                |at: usize, value: u32| memory[at..at + 4].copy_from_slice(&value.to_le_bytes());
            put(local.game_logic + THING_LIST, FIRST as u32);
            put(local.game_logic + THING_LIST + 4, LAST as u32);
            put(FIRST + NEXT, LAST as u32);
            put(LAST + PREVIOUS, FIRST as u32);
            for (at, body, id) in [(FIRST, BODY_A, 42), (LAST, BODY_B, 43)] {
                put(at, profile.thing_vtable);
                put(at + OBJECT_ID, id);
                put(at + OWNER, local.player as u32);
                put(at + BODY, body as u32);
                put(body + 4, 1f32.to_bits());
                put(body + 12, 1f32.to_bits());
                put(at + unit_orders::AI, 0x17000);
                let stance = at + 0x6000;
                put(at + unit_orders::STANCES, stance as u32);
                put(stance, unit_orders::STANCES_VTABLE as u32);
                put(stance + unit_orders::MODULE_OBJECT, at as u32);
                put(
                    stance + unit_orders::STANCE_VALUE,
                    if at == FIRST { 2 } else { 1 },
                );
            }
            put(0x17000, 0x18000);
            put(0x18000 + profile::MOVE_SLOT, profile.move_function);
            for &(at, value) in changes {
                put(at, value);
            }
            prepare(
                &mut |at, dst| {
                    dst.copy_from_slice(
                        memory
                            .get(at..at + dst.len())
                            .ok_or(io::ErrorKind::UnexpectedEof)?,
                    );
                    Ok(())
                },
                0,
                &local,
                &profile,
                42,
                UnitOrder::Group {
                    members: vec![43],
                    order: Box::new(order),
                },
            )
        };
        let point = [10., 20., 30.];
        for (order, expected) in [
            (UnitOrder::MoveTo(point), 532),
            (
                UnitOrder::TacticalMove {
                    mode: MoveMode::Attack,
                    position: point,
                },
                533,
            ),
            (UnitOrder::Stop, 538),
            (UnitOrder::Scatter, 539),
            (UnitOrder::SetStance(Stance::HoldGround), 558),
        ] {
            let batch = prepare_group(order, &[]).unwrap();
            assert_eq!(batch.header(), [GROUP_MODE, 2, 0]);
            assert_eq!(batch.message()[0], expected);
            assert_eq!(batch.data[0][1], 42);
            assert_eq!(batch.data[1][1], 43);
        }
        // One unit is already at the destination. The rest can still move.
        assert!(
            prepare_group(
                UnitOrder::MoveTo([10., 0., 0.]),
                &[(LAST + POSITION, 10f32.to_bits())]
            )
            .is_ok()
        );
        assert!(
            prepare_group(
                UnitOrder::SetStance(Stance::HoldGround),
                &[(LAST + unit_orders::STANCES, 0)]
            )
            .is_err()
        );
        for change in [
            (LAST + OWNER, 0),
            (LAST + OBJECT_ID, 99),
            (LAST + CONTAINER_ID, 1),
            (LAST + GARRISON_WORD, GARRISON_MASK),
            (BODY_B + 4, 0),
            (LAST + unit_orders::AI, 0),
            (local.player + PLAYER_ORDER_MODE, 2),
        ] {
            assert!(prepare_group(UnitOrder::Stop, &[change]).is_err());
        }
    }

    #[test]
    fn batch_header_and_slots_match_the_typed_callback_layout() {
        let mut batch = Batch::new(RouteMode::Plan);
        batch
            .push(1000, 42, MOVE, [10, 20, 30, ATTACK_MOVE, 0, 0])
            .unwrap();
        batch
            .push(2000, 43, ATTACK, [3000, 4000, 44, 5000, 0, 100])
            .unwrap();
        assert_eq!(batch.header(), [2, 2, 0]);
        assert_eq!(
            batch.data[0],
            [1000, 42, 10, 20, 30, ATTACK_MOVE, 0, 0, 533]
        );
        assert_eq!(batch.data[1], [2000, 43, 3000, 4000, 44, 5000, 0, 100, 525]);
        assert!(batch.push(1000, 42, MOVE, [0, 0, 0, STOP, 0, 0]).is_err());
        assert!(batch.push(1000, 42, RALLY, [0; 6]).is_err());
        assert_eq!(batch.header()[1], 2);
        assert_eq!(Batch::new(RouteMode::Waypoints).header()[0], 1);
        let mut patrol = Batch::new(RouteMode::Patrol);
        for _ in 0..ROUTE_LIMIT {
            patrol.push(1000, 42, MOVE, [0; 6]).unwrap();
        }
        assert_eq!(patrol.header(), [2, 32, 0]);
        assert!(patrol.push(1000, 42, MOVE, [0; 6]).is_err());
    }
}
