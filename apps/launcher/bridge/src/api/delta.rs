//! Deltas borrow both samples. No JSON trees or cloned telemetry are needed for comparison.
use super::telemetry::*;
use serde::Serialize;
use std::collections::HashMap;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Delta<'a> {
    match_id: Uuid,
    base_sequence: u64,
    sequence: u64,
    #[serde(with = "time::serde::rfc3339")]
    captured_at: OffsetDateTime,
    freshness: SnapshotState,
    #[serde(flatten)]
    local: Friendly<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    map_building_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    map_buildings: Option<Rows<'a, Building>>,
    // Absent means unchanged. Null explicitly marks the data as unavailable.
    #[serde(skip_serializing_if = "Option::is_none")]
    allies: Option<Option<Vec<Side<'a, PlayerTelemetry, Friendly<'a>>>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    enemies: Option<Option<Vec<Side<'a, EnemyTelemetry, Forces<'a>>>>>,
}

impl Delta<'_> {
    pub(crate) fn is_tick(&self) -> bool {
        self.local.is_empty()
            && self.map_building_count.is_none()
            && self.map_buildings.is_none()
            && self.allies.is_none()
            && self.enemies.is_none()
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum Side<'a, T, D> {
    Full(&'a T),
    Patch {
        base: usize,
        #[serde(flatten)]
        changes: D,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Friendly<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    player: Option<&'a Player>,
    #[serde(skip_serializing_if = "Option::is_none")]
    credits: Option<Option<i32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unit_roster: Option<&'a Option<Vec<UnitIdentity>>>,
    #[serde(flatten)]
    forces: Forces<'a>,
}

impl Friendly<'_> {
    fn is_empty(&self) -> bool {
        self.player.is_none()
            && self.credits.is_none()
            && self.unit_roster.is_none()
            && self.forces.unit_count.is_none()
            && self.forces.units.is_none()
            && self.forces.building_count.is_none()
            && self.forces.buildings.is_none()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Forces<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    unit_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    units: Option<Rows<'a, Unit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    building_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    buildings: Option<Rows<'a, Building>>,
}

// Preserve exact array order, including rows without an ID. A number reuses a row
// of the validated baseline. An object replaces the entire row, clearing old optionals.
type Rows<'a, T> = Vec<Row<'a, T>>;

#[derive(Serialize)]
#[serde(untagged)]
enum Row<'a, T> {
    Reuse(usize),
    Replace(&'a T),
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Id<'a> {
    Text(&'a str),
    Native(u32),
}

fn unit_id(unit: &Unit) -> Option<Id<'_>> {
    unit.observation_id
        .as_deref()
        .map(Id::Text)
        .or_else(|| unit.native_id.map(Id::Native))
        .or_else(|| unit.control.as_ref().map(|c| Id::Text(&c.instance_id)))
}

fn building_id(building: &Building) -> Option<Id<'_>> {
    building.instance_id.as_deref().map(Id::Text)
}

fn rows<'a, T: PartialEq>(
    before: &'a [T],
    after: &'a [T],
    id: fn(&T) -> Option<Id<'_>>,
) -> Option<Rows<'a, T>> {
    if before == after {
        return None;
    }
    // Only index IDs if a row actually moved. Moving in world space alone
    // generally preserves the order of the game's object list.
    let mut indices = None;
    Some(
        after
            .iter()
            .enumerate()
            .map(|(i, item)| {
                if before.get(i) == Some(item) {
                    return Row::Reuse(i);
                }
                if let Some(key) = id(item)
                    && before.get(i).and_then(id) != Some(key)
                {
                    let index = indices.get_or_insert_with(|| {
                        before
                            .iter()
                            .enumerate()
                            .filter_map(|(n, v)| Some((id(v)?, n)))
                            .collect::<HashMap<_, _>>()
                    });
                    if let Some(&old) = index.get(&key)
                        && before[old] == *item
                    {
                        return Row::Reuse(old);
                    }
                }
                Row::Replace(item)
            })
            .collect(),
    )
}

fn friendly<'a>(old: &'a PlayerTelemetry, new: &'a PlayerTelemetry) -> Friendly<'a> {
    // Credits change much more often than the protocol list.
    let Player {
        id,
        color,
        faction,
        credits,
        power,
        protocol_points,
        protocols,
        selectable_protocols,
    } = &new.player;
    let p = &old.player;
    let replace = *id != p.id
        || *color != p.color
        || *faction != p.faction
        || *power != p.power
        || *protocol_points != p.protocol_points
        || *protocols != p.protocols
        || *selectable_protocols != p.selectable_protocols;
    Friendly {
        player: replace.then_some(&new.player),
        credits: (!replace && *credits != p.credits).then_some(*credits),
        unit_roster: (old.unit_roster != new.unit_roster).then_some(&new.unit_roster),
        forces: Forces {
            unit_count: (new.unit_count != old.unit_count).then_some(new.unit_count),
            units: rows(&old.units, &new.units, unit_id),
            building_count: (new.building_count != old.building_count)
                .then_some(new.building_count),
            buildings: rows(&old.buildings, &new.buildings, building_id),
        },
    }
}

fn sides<'a, T: PartialEq, D>(
    old: &'a Option<Vec<T>>,
    new: &'a Option<Vec<T>>,
    same: impl Fn(&T, &T) -> bool,
    changes: impl Fn(&'a T, &'a T) -> D,
) -> Option<Option<Vec<Side<'a, T, D>>>> {
    if old == new {
        return None;
    }
    Some(new.as_ref().map(|group| {
        let prior = old.as_deref().unwrap_or_default();
        group
            .iter()
            .map(|next| {
                if let Some(base) = prior.iter().position(|p| same(p, next)) {
                    Side::Patch {
                        base,
                        changes: changes(&prior[base], next),
                    }
                } else {
                    Side::Full(next)
                }
            })
            .collect()
    }))
}

pub(crate) fn between<'a>(previous: &'a Snapshot, current: &'a Snapshot) -> Delta<'a> {
    let (old, new) = (&previous.telemetry, &current.telemetry);
    Delta {
        match_id: current.match_id,
        base_sequence: previous.sequence,
        sequence: current.sequence,
        captured_at: current.captured_at,
        freshness: current.freshness,
        local: friendly(&old.local, &new.local),
        map_building_count: (new.map_building_count != old.map_building_count)
            .then_some(new.map_building_count),
        map_buildings: rows(&old.map_buildings, &new.map_buildings, building_id),
        allies: sides(
            &old.allies,
            &new.allies,
            |a, b| a.player.id == b.player.id,
            friendly,
        ),
        enemies: sides(
            &old.enemies,
            &new.enemies,
            |a, b| a.player_id == b.player_id && a.color == b.color && a.faction == b.faction,
            |a, b| Forces {
                unit_count: (b.unit_count != a.unit_count).then_some(b.unit_count),
                units: rows(&a.units, &b.units, unit_id),
                building_count: (b.building_count != a.building_count).then_some(b.building_count),
                buildings: rows(&a.buildings, &b.buildings, building_id),
            },
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::demo::capture::demo_sample;
    use serde_json::{Value, json, to_value};

    fn sample() -> Snapshot {
        Snapshot {
            match_id: Uuid::new_v4(),
            sequence: 1,
            captured_at: OffsetDateTime::now_utc(),
            freshness: SnapshotState::Fresh,
            telemetry: demo_sample(5000),
        }
    }

    #[test]
    fn rows_preserve_order_and_identify_changes_even_with_missing_ids() {
        let old = sample();
        let mut next = old.clone();
        next.sequence = 3;
        let local = &mut next.telemetry.local;
        local.units.swap(0, 2);
        local.units.truncate(3);
        local.units[1].object.position.x += 1.0;
        local.unit_count = 3;
        local.buildings.swap(1, 2);
        next.telemetry.map_buildings[1].object.health = None;
        let patch = to_value(between(&old, &next)).unwrap();
        assert_eq!(patch["units"], json!([2, next.telemetry.local.units[1], 0]));
        assert_eq!(patch["buildings"], json!([0, 2, 1, 3]));
        assert!(patch["mapBuildings"][1].is_object());
        assert_eq!(patch["mapBuildings"][0], 0);
        assert_eq!(patch["unitCount"], 3);
        assert!(patch.get("player").is_none());
        assert!(patch.get("allies").is_none());
    }

    #[test]
    fn credits_and_optional_rosters_can_be_cleared_without_replacing_players() {
        let mut old = sample();
        old.telemetry.local.unit_roster = Some(vec![]);
        let mut next = old.clone();
        next.sequence += 1;
        next.telemetry.local.player.credits = None;
        next.telemetry.local.unit_roster = None;
        next.telemetry.allies.as_mut().unwrap().swap(0, 1);
        next.telemetry.enemies = None;
        let patch = to_value(between(&old, &next)).unwrap();
        for key in ["credits", "unitRoster", "enemies"] {
            assert_eq!(patch.get(key), Some(&Value::Null));
        }
        assert_eq!(patch["allies"], json!([{"base": 1}, {"base": 0}]));
        assert!(patch.get("player").is_none());
        next.telemetry.local.player.protocols = None;
        let replaced = to_value(between(&old, &next)).unwrap();
        assert!(replaced.get("credits").is_none());
        assert_eq!(replaced["player"], json!(next.telemetry.local.player));
    }
}
