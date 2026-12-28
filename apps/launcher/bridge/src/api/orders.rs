use super::{player, production, unit_command};
use serde::de::{MapAccess, Visitor, value::MapAccessDeserializer};
use serde::{Deserialize, Deserializer, Serialize};
use std::{fmt, marker::PhantomData};
use uuid::Uuid;

// Serde also accepts structs and tagged enums as positional arrays. HTTP only
// accepts named JSON objects, including at the action and target boundaries.
#[derive(Deserialize)]
#[serde(transparent, bound(deserialize = "T: Deserialize<'de>"))]
pub struct Body<T>(#[serde(deserialize_with = "object")] pub T);

pub fn object<'de, D: Deserializer<'de>, T: Deserialize<'de>>(input: D) -> Result<T, D::Error> {
    struct Object<T>(PhantomData<T>);

    impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
        type Value = T;

        fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
            formatter.write_str("a JSON object")
        }

        fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<T, M::Error> {
            T::deserialize(MapAccessDeserializer::new(map))
        }
    }

    input.deserialize_map(Object(PhantomData))
}

// Each endpoint decodes its own strict body before sharing lease checks and dispatch.
pub enum Order {
    Unit(unit_command::Order),
    Building(production::Order),
    Player(player::Order),
}

impl Order {
    pub fn match_id(&self) -> Uuid {
        match self {
            Self::Unit(order) => order.match_id,
            Self::Building(order) => order.match_id,
            Self::Player(order) => order.match_id,
        }
    }
}

pub fn nonempty_id<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let id = String::deserialize(deserializer)?;
    if id.is_empty() {
        return Err(serde::de::Error::custom("empty identifier"));
    }
    Ok(id)
}

// JSON Schema treats integral numbers such as 1.0 and 1e0 as integers.
pub fn integer<'de, D, T>(input: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: TryFrom<u32>,
    T::Error: fmt::Display,
{
    let number = f64::deserialize(input)?;
    let value = number as u32;
    if f64::from(value) != number {
        return Err(serde::de::Error::custom(
            "expected an unsigned 32-bit integer",
        ));
    }
    T::try_from(value).map_err(serde::de::Error::custom)
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Position {
    #[serde(deserialize_with = "coordinate")]
    pub x: f32,
    #[serde(deserialize_with = "coordinate")]
    pub y: f32,
    #[serde(deserialize_with = "coordinate")]
    pub z: f32,
}

fn coordinate<'de, D: Deserializer<'de>>(deserializer: D) -> Result<f32, D::Error> {
    let value = f64::deserialize(deserializer)?;
    if !(-65_536.0..=65_536.0).contains(&value) {
        return Err(serde::de::Error::custom("command coordinate out of bounds"));
    }
    Ok(value as f32)
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    #[cfg(any(windows, test))]
    Submitted,
    Applied,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Receipt {
    pub status: Status,
    pub sequence: u64,
}
