//! Typed player orders for Steam TUC 1.12. Only this closed set of recipes
//! reaches the player stream. Internal action numbers are not message IDs.
use super::protocol::*;
use crate::model::InputError;

pub(super) const SELECT_SILENT: u32 = 502;
pub(super) const ARG_INT: u32 = 0;
pub(super) const ARG_FLOAT: u32 = 1;
pub(super) const ARG_BOOL: u32 = 2;
pub(super) const ARG_OBJECT: u32 = 4;
pub(super) const ARG_POSITION: u32 = 7;
// Resolved from the verified production interface on the simulation thread.
// This is encoded as an integer in the game, never as an extra argument type.
pub(super) const ARG_QUEUE: u32 = 8;
pub(super) const MAX_ARGS: usize = 7;
pub(super) const ARG_WORDS: usize = 4;
pub(super) const MESSAGE_WORDS: usize = 2 + MAX_ARGS * ARG_WORDS;

#[derive(Clone, Copy)]
enum Arg {
    Int(u32),
    Float(u32),
    Bool(bool),
    Object(u32),
    Position([u32; 3]),
    Queue,
}

impl Arg {
    fn words(self) -> [u32; ARG_WORDS] {
        match self {
            Self::Int(n) => [ARG_INT, n, 0, 0],
            Self::Float(n) => [ARG_FLOAT, n, 0, 0],
            Self::Bool(b) => [ARG_BOOL, u32::from(b), 0, 0],
            Self::Object(n) => [ARG_OBJECT, n, 0, 0],
            Self::Position([x, y, z]) => [ARG_POSITION, x, y, z],
            Self::Queue => [ARG_QUEUE, 0, 0, 0],
        }
    }
}

fn message(id: u32, args: &[Arg]) -> [u32; MESSAGE_WORDS] {
    assert!(args.len() <= MAX_ARGS);
    let mut words = [0; MESSAGE_WORDS];
    words[0] = id;
    words[1] = args.len() as u32;
    for (dst, arg) in words[2..].chunks_exact_mut(ARG_WORDS).zip(args) {
        dst.copy_from_slice(&arg.words());
    }
    words
}

// The special-power, stance and evacuation handlers take an explicit group
// (count followed by IDs). Never send -1, which would mean the user's selection.
pub(super) fn encode(
    actor: u32,
    action: u32,
    args: [u32; 6],
) -> Result<[u32; MESSAGE_WORDS], InputError> {
    use Arg::*;
    let [a, b, c, d, e, f] = args;
    let unit = Object(actor);
    let one = Int(1);
    let none = Object(0);
    let flags = Int(0);
    let position = Position([c, d, e]);
    Ok(match action {
        // Both PlayerTech purchase paths (RVAs 0x61b3e9 and 0x622386)
        // append message 590 and the asset-name hash as a single integer.
        SELECT_PROTOCOL
            if actor == 0 && b > 0 && crate::catalogs::protocols::ALLIED_OPENING.contains(&a) =>
        {
            message(590, &[Int(a)])
        }
        MOVE => message(532, &[Position([a, b, c])]),
        ATTACK => message(525, &[Object(c)]),
        SET_STANCE if a <= 3 => message(558, &[Int(a), one, unit]),
        SET_MODE | POWER_ON_SELF => message(510, &[Int(a), flags, one, unit, none]),
        POWER_ON_LOCATION if b == 1 => {
            message(512, &[Int(a), position, Float(f), none, flags, one, unit])
        }
        POWER_ON_LOCATION => message(511, &[Int(a), position, none, flags, one, unit]),
        POWER_ON_OBJECT => message(513, &[Int(a), Object(c), flags, one, unit]),
        UNLOAD => message(524, &[one, unit]),
        // Steam 1.12 UI RVAs 0x66a7ac and 0x62e910: upgrade ID then explicit group.
        UPGRADE_CLEARANCE
            if a == crate::catalogs::production::ALLIED_TECH2
                && crate::catalogs::buildings::canonical_id(b) == 0x61A0_93F6
                && !matches!(actor, 0 | u32::MAX) =>
        {
            message(515, &[Int(a), one, unit])
        }
        QUEUE_PRODUCTION if d == 1 && c == 0 => message(519, &[unit, Int(a), Queue]),
        QUEUE_PRODUCTION if d == 0 && c <= 1 => message(517, &[unit, Int(a), Bool(c == 1), Queue]),
        PLACE_STRUCTURE => message(521, &[unit, Int(a), one, position, Float(f)]),
        SELL => message(522, &[unit]),
        SET_REPAIR if a <= 1 => message(if a == 1 { 552 } else { 553 }, &[unit]),
        _ => return Err(InputError::CommandRejected),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields(action: u32, args: [u32; 6]) -> (u32, Vec<[u32; 4]>) {
        let data = encode(237, action, args).unwrap();
        (
            data[0],
            data[2..]
                .chunks_exact(4)
                .take(data[1] as usize)
                .map(|v| v.try_into().unwrap())
                .collect(),
        )
    }

    #[test]
    fn protocol_purchase_is_a_single_integer_without_an_actor() {
        let args = [0xDD6C4C5B, 1, 0, 0, 0, 0];
        let order = encode(0, SELECT_PROTOCOL, args).unwrap();
        assert_eq!(&order[..6], &[590, 1, ARG_INT, args[0], 0, 0]);
        assert!(encode(237, SELECT_PROTOCOL, args).is_err());
        assert!(encode(0, SELECT_PROTOCOL, [0xDD6C4C5B, 0, 0, 0, 0, 0]).is_err());
        assert!(encode(0, SELECT_PROTOCOL, [0xD40D5B6A, 1, 0, 0, 0, 0]).is_err());
    }

    #[test]
    fn clearance_only_targets_one_allied_yard_with_the_fixed_upgrade() {
        let args = [0xB0AD_E8C1, 0x61A0_93F6, 0, 0, 0, 0];
        assert_eq!(
            fields(UPGRADE_CLEARANCE, args),
            (515, vec![[0, args[0], 0, 0], [0, 1, 0, 0], [4, 237, 0, 0]])
        );
        assert!(encode(0, UPGRADE_CLEARANCE, args).is_err());
        for i in [0, 1] {
            let mut invalid = args;
            invalid[i] = 0x8209C058;
            assert!(encode(237, UPGRADE_CLEARANCE, invalid).is_err());
        }
    }

    #[test]
    fn production_keeps_the_producer_queue_and_typed_batch_flag() {
        let producer = [4, 237, 0, 0];
        let item = [0, 0x139cbc97, 0, 0];
        let queue = [ARG_QUEUE, 0, 0, 0];
        for batch in [0, 1] {
            assert_eq!(
                fields(QUEUE_PRODUCTION, [item[1], 0, batch, 0, 0, 0]),
                (517, vec![producer, item, [2, batch, 0, 0], queue])
            );
        }
        for hash in [0x8ece261c, 0x509bd329, 0x89b86e3d] {
            assert_eq!(
                fields(QUEUE_PRODUCTION, [hash, 0, 0, 1, 0, 0]),
                (519, vec![producer, [0, hash, 0, 0], queue])
            );
            assert_eq!(
                fields(PLACE_STRUCTURE, [hash, 0, 10, 20, 30, 40]),
                (
                    521,
                    vec![
                        producer,
                        [0, hash, 0, 0],
                        [0, 1, 0, 0],
                        [7, 10, 20, 30],
                        [1, 40, 0, 0]
                    ]
                )
            );
        }
        assert!(encode(237, QUEUE_PRODUCTION, [1, 2, 1, 1, 0, 0]).is_err());
    }

    #[test]
    fn targets_are_ids_and_never_pointers_or_implicit_groups() {
        let actor = [4, 237, 0, 0];
        let target = [4, 42, 0, 0];
        let one = [0, 1, 0, 0];
        let none = [4, 0, 0, 0];
        let flag = [0; 4];
        let hash = [0, 123, 0, 0];
        let point = [7, 42, 43, 44];
        let args = [123, 1, 42, 43, 44, 45];
        assert_eq!(fields(MOVE, [42, 43, 44, 0, 0, 0]), (532, vec![point]));
        assert_eq!(fields(ATTACK, args), (525, vec![target]));
        assert_eq!(
            fields(SET_STANCE, [2, 0, 0, 0, 0, 0]),
            (558, vec![[0, 2, 0, 0], one, actor])
        );
        assert_eq!(fields(UNLOAD, args), (524, vec![one, actor]));
        for action in [SET_MODE, POWER_ON_SELF] {
            assert_eq!(
                fields(action, args),
                (510, vec![hash, flag, one, actor, none])
            );
        }
        assert_eq!(
            fields(POWER_ON_OBJECT, args),
            (513, vec![hash, target, flag, one, actor])
        );
        assert_eq!(
            fields(POWER_ON_LOCATION, args),
            (
                512,
                vec![hash, point, [1, 45, 0, 0], none, flag, one, actor]
            )
        );
        assert_eq!(
            fields(POWER_ON_LOCATION, [123, 0, 42, 43, 44, 45]),
            (511, vec![hash, point, none, flag, one, actor])
        );
        assert_eq!(fields(SELL, args), (522, vec![actor]));
        assert_eq!(fields(SET_REPAIR, [1; 6]), (552, vec![actor]));
        assert_eq!(fields(SET_REPAIR, [0; 6]), (553, vec![actor]));
        assert!(encode(237, u32::MAX, args).is_err());
    }
}
