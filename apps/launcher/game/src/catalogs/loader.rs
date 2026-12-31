//! Deserialize only the fields used by the launcher. Resolve and validate all
//! cross-references before publishing the immutable catalog.
use super::{
    BuildingDefinition, GameCatalog, ProtocolDefinition, UnitDefinition, WeaponLimits,
    units::ToggleMode,
};
#[cfg(any(windows, test))]
use crate::model::AbilityDispatch;
use crate::model::{Ability, Faction, ProductionOption, TargetKind};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize, Clone, Copy)]
#[serde(try_from = "String")]
struct Id(u32);

impl TryFrom<String> for Id {
    type Error = String;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if let Some(hex) = value.strip_prefix("0x")
            && hex.len() == 8
            && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F'))
            && let Ok(id) = u32::from_str_radix(hex, 16)
            && id != 0
        {
            return Ok(Self(id));
        }
        Err(format!("invalid catalog ID {value}"))
    }
}

#[derive(Deserialize)]
pub(super) struct Source {
    veterancy: Veterancy,
    #[serde(rename = "shrinkRay")]
    shrink_ray: ShrinkRay,
    objects: Vec<Object>,
    protocols: Vec<Protocol>,
}

#[derive(Deserialize)]
struct Veterancy {
    #[serde(rename = "heroicRange")]
    heroic_range: f64,
}

#[derive(Deserialize)]
struct ShrinkRay {
    range: f64,
}

#[derive(Deserialize)]
struct WeaponCatalog {
    loadouts: HashMap<String, Loadout>,
}

#[derive(Deserialize)]
struct Loadout {
    #[serde(rename = "kindOf")]
    kinds: HashSet<String>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Category {
    Unit,
    Building,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Object {
    id: Id,
    template: String,
    name: String,
    faction: String,
    category: Category,
    control: Option<String>,
    #[serde(default)]
    yard: bool,
    #[serde(default)]
    deploys_yard: bool,
    deploys_into: Option<Id>,
    cost: Option<i32>,
    #[serde(default)]
    variants: Vec<Id>,
    #[serde(default)]
    products: Vec<Id>,
    #[serde(default)]
    requires: Vec<Id>,
    upgrade: Option<Upgrade>,
    #[serde(default)]
    abilities: Vec<Skill>,
    attack: Option<Attack>,
    mode: Option<Mode>,
}

#[derive(Deserialize)]
struct Upgrade {
    #[serde(rename = "anyOf")]
    any_of: Vec<Id>,
    label: String,
}

#[derive(Deserialize)]
struct Skill {
    id: String,
    label: String,
    target: TargetKind,
    hash: Option<Id>,
    #[serde(rename = "type")]
    target_type: Option<u32>,
}

#[derive(Deserialize)]
struct Mode {
    normal: String,
    alternate: String,
    hash: Id,
}

#[derive(Deserialize)]
struct Protocol {
    id: Id,
    faction: String,
    name: String,
    active: bool,
    family: u8,
    rank: u8,
    opening: Option<String>,
}

#[derive(Deserialize)]
struct Attack {
    #[serde(flatten)]
    normal: Weapon,
    alternate: Option<Weapon>,
    #[serde(default, rename = "airOnly")]
    air_only: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Weapon {
    range: u32,
    air: Option<u32>,
    weapon_range: Option<u32>,
    weapon_air: Option<u32>,
    #[serde(default)]
    minimum_range: u16,
}

impl Source {
    pub(super) fn parse(game: &str) -> Result<Self, String> {
        serde_json::from_str(game).map_err(|e| format!("game-catalog.json: {e}"))
    }

    pub(super) fn index(&self, weapons: &str) -> Result<GameCatalog<'_>, String> {
        let weapons: WeaponCatalog =
            serde_json::from_str(weapons).map_err(|e| format!("weapon-catalog.json: {e}"))?;
        if self.objects.is_empty() || self.protocols.is_empty() {
            return Err("game-catalog.json: missing objects or protocols".into());
        }
        if self.veterancy.heroic_range < 1.
            || !(0. < self.shrink_ray.range && self.shrink_ray.range < 1.)
        {
            return Err("invalid range modifiers".into());
        }
        let mut catalog = GameCatalog::default();
        let mut ids = HashSet::new();
        let mut register = |Id(id)| {
            if !ids.insert(id) {
                return Err(format!("duplicate catalog ID {id:#010X}"));
            }
            Ok(())
        };
        let mut objects = HashMap::new();
        for object in &self.objects {
            register(object.id)?;
            let id = object.id.0;
            objects.insert(id, object);
            for &variant in &object.variants {
                register(variant)?;
                catalog.variants.insert(variant.0, id);
            }
        }
        for object in &self.objects {
            let id = object.id.0;
            if object.name.is_empty()
                || object.template.is_empty()
                || object.cost.is_some_and(|cost| cost < 0)
            {
                return Err(format!("invalid object {id:#010X}"));
            }
            match object.category {
                Category::Building => {
                    catalog.buildings.insert(id, object.building(&objects)?);
                }
                Category::Unit => {
                    catalog
                        .units
                        .insert(id, object.unit(&objects, self, &weapons)?);
                }
            }
            if !object.requires.is_empty() {
                let mut requires = Vec::new();
                for &Id(key) in &object.requires {
                    if key == id
                        || !objects.get(&key).is_some_and(|o| {
                            o.category == Category::Building && o.faction == object.faction
                        })
                    {
                        return Err(format!("invalid prerequisite {key:#010X} at {id:#010X}"));
                    }
                    requires.push(key);
                }
                catalog.requires.insert(id, requires);
            }
            if let Some(upgrade) = &object.upgrade {
                if upgrade.any_of.is_empty() || upgrade.label.is_empty() {
                    return Err(format!("invalid upgrade at {id:#010X}"));
                }
                let choices = upgrade.any_of.iter().map(|hash| hash.0).collect();
                catalog.upgrades.insert(id, (choices, &upgrade.label));
            }
        }
        let mut openings = HashSet::new();
        for p in &self.protocols {
            register(p.id)?;
            if p.name.is_empty() || !matches!(p.faction.as_str(), "allies" | "soviet" | "japan") {
                return Err(format!("invalid protocol {:#010X}", p.id.0));
            }
            if let Some(key) = &p.opening {
                if p.faction != "allies" || key.is_empty() || !openings.insert(key) {
                    return Err(format!("invalid opening protocol {}", p.name));
                }
                catalog.opening.push(p.id.0);
            }
            catalog.protocols.insert(
                p.id.0,
                ProtocolDefinition {
                    name: &p.name,
                    active: p.active,
                    family: p.family,
                    rank: p.rank,
                },
            );
        }
        Ok(catalog)
    }
}

impl Object {
    fn building(&self, objects: &HashMap<u32, &Self>) -> Result<BuildingDefinition<'_>, String> {
        let id = self.id.0;
        if self.attack.is_some()
            || self.deploys_yard
            || self.deploys_into.is_some()
            || self.mode.is_some()
            || !self.abilities.is_empty()
            || !matches!(
                self.faction.as_str(),
                "neutral" | "allies" | "soviet" | "japan"
            )
        {
            return Err(format!("invalid building {id:#010X}"));
        }
        let mut offered = HashSet::new();
        let mut products = Vec::with_capacity(self.products.len());
        for &Id(key) in &self.products {
            let product = objects
                .get(&key)
                .filter(|p| p.faction == self.faction && offered.insert(key))
                .ok_or_else(|| format!("invalid product {key:#010X} at {id:#010X}"))?;
            products.push(ProductionOption {
                template_hash: key,
                base_cost: product
                    .cost
                    .ok_or_else(|| format!("missing price for {key:#010X}"))?,
                structure: product.category == Category::Building,
            });
        }
        Ok(BuildingDefinition {
            name: &self.name,
            neutral: self.faction == "neutral",
            products,
        })
    }

    fn unit(
        &self,
        objects: &HashMap<u32, &Self>,
        data: &Source,
        weapons: &WeaponCatalog,
    ) -> Result<UnitDefinition<'_>, String> {
        let id = self.id.0;
        let faction = match self.faction.as_str() {
            "allies" => Faction::Allies,
            "japan" => Faction::Japan,
            "soviet" => Faction::Soviet,
            _ => return Err(format!("invalid faction at {id:#010X}")),
        };
        if !self.variants.is_empty() || !self.products.is_empty() || self.yard {
            return Err(format!("unexpected building fields at {id:#010X}"));
        }
        let loadout = weapons
            .loadouts
            .get(&self.template)
            .ok_or_else(|| format!("missing weapon loadout for {}", self.template))?;
        let kinds = &loadout.kinds;
        let submarine = kinds.contains("SUBMARINE");
        let water_vehicle = kinds.contains("VEHICLE")
            && !kinds.contains("INFANTRY")
            && (submarine || kinds.contains("SHIP") || kinds.contains("AMPHIBIOUS"));
        let abilities = self.skills()?;
        if (self.deploys_yard || self.deploys_into.is_some())
            && !abilities
                .iter()
                .any(|a| a.id == "deploy" && a.target == TargetKind::Position)
        {
            return Err(format!("missing position deployment at {id:#010X}"));
        }
        if let Some(Id(key)) = self.deploys_into
            && (self.deploys_yard
                || !objects.get(&key).is_some_and(|b| {
                    b.category == Category::Building && !b.yard && b.faction == self.faction
                }))
        {
            return Err(format!(
                "invalid deployment target {key:#010X} at {id:#010X}"
            ));
        }
        let mode = self.mode.as_ref().map(|m| ToggleMode {
            normal: &m.normal,
            alternate: &m.alternate,
            power_hash: m.hash.0,
        });
        let mut primary = None;
        let mut alternate = None;
        if let Some(attack) = &self.attack {
            let limits = |weapon: &Weapon| {
                weapon
                    .limits(
                        attack.air_only,
                        self.control.as_deref() == Some("vehicle"),
                        data,
                    )
                    .ok_or_else(|| format!("invalid weapon limits at {id:#010X}"))
            };
            primary = Some(limits(&attack.normal)?);
            alternate = attack.alternate.as_ref().map(limits).transpose()?;
            if alternate.is_some() && mode.is_none() {
                return Err(format!("missing weapon mode at {id:#010X}"));
            }
        }
        Ok(UnitDefinition {
            name: &self.name,
            faction,
            submarine,
            water_vehicle,
            mode,
            primary,
            alternate,
            abilities,
        })
    }

    fn skills(&self) -> Result<Vec<Ability<'_>>, String> {
        let mut seen = HashSet::new();
        let mut abilities = Vec::with_capacity(self.abilities.len());
        for skill in &self.abilities {
            let Skill {
                ref id,
                ref label,
                target,
                hash,
                target_type,
            } = *skill;
            if id.is_empty() || label.is_empty() || !seen.insert(id) {
                return Err(format!(
                    "invalid or duplicate ability {id} on {}",
                    self.template
                ));
            }
            let valid = if id == "unload" {
                target == TargetKind::None && hash.is_none() && target_type.is_none()
            } else {
                hash.is_some()
                    && matches!(
                        (target, target_type),
                        (TargetKind::None, Some(4))
                            | (TargetKind::Position, Some(0 | 1 | 3))
                            | (TargetKind::EnemyVehicle | TargetKind::Infantry, Some(2))
                    )
            };
            if !valid {
                return Err(format!("invalid dispatch for {id} on {}", self.template));
            }
            abilities.push(Ability {
                id,
                label,
                target,
                #[cfg(any(windows, test))]
                dispatch: match (hash, target_type) {
                    (Some(Id(hash)), Some(target_type)) => {
                        AbilityDispatch::Power { hash, target_type }
                    }
                    _ => AbilityDispatch::Unload,
                },
            });
        }
        Ok(abilities)
    }
}

impl Weapon {
    fn limits(&self, air_only: bool, vehicle: bool, data: &Source) -> Option<WeaponLimits> {
        let ground = self.weapon_range.unwrap_or(self.range);
        let air = self.weapon_air.or(self.air);
        let minimum = u32::from(self.minimum_range);
        if self.range == 0
            || ground == 0
            || minimum > ground
            || ((air_only || self.weapon_air.is_some()) && self.air.is_none())
            || self.air == Some(0)
            || air.is_some_and(|n| n == 0 || n < minimum)
        {
            return None;
        }
        Some(WeaponLimits {
            ground: (self.range, ground),
            air: self.air.zip(air),
            minimum,
            air_only,
            vehicle,
            heroic_range: data.veterancy.heroic_range,
            shrunk_range: data.shrink_ray.range,
        })
    }
}
