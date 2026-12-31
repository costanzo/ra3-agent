//! Deserialize only the fields used by the launcher. Resolve and validate all
//! cross-references before publishing the immutable catalog.
use super::{
    BuildingDefinition, GameCatalog, ProtocolDefinition, UnitDefinition, WeaponLimits,
    resources::Resources, units::ToggleMode,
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

pub(super) struct Source {
    units: Vec<Object>,
    buildings: Vec<Object>,
    production: HashMap<String, Production>,
    technologies: Technologies,
    abilities: HashMap<String, Actions>,
    attacks: HashMap<String, Attack>,
    protocols: Vec<Protocol>,
    modifiers: Modifiers,
    weapons: WeaponCatalog,
    locale: Locale,
    dispatch: Dispatch,
}

#[derive(Deserialize)]
struct Locale {
    objects: HashMap<String, String>,
    protocols: HashMap<String, String>,
    terms: HashMap<String, String>,
}

fn label<'a>(names: &'a HashMap<String, String>, key: &str) -> Result<&'a str, String> {
    names
        .get(key)
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("missing translation for {key}"))
}

#[derive(Deserialize)]
struct Modifiers {
    #[serde(rename = "Unit_Heroic")]
    heroic: RangeModifier,
    #[serde(rename = "AttributeMod_AlliedSupportAircraftShrinkRay")]
    shrink_ray: RangeModifier,
}

#[derive(Deserialize)]
struct RangeModifier {
    range: f64,
}

#[derive(Deserialize)]
struct WeaponCatalog {
    loadouts: HashMap<String, Classification>,
}

#[derive(Deserialize)]
struct Loadout {
    #[serde(rename = "kindOf")]
    kinds: HashSet<String>,
}

// Keep only the two flags needed by the launcher, not every XML tag.
#[derive(Deserialize)]
#[serde(from = "Loadout")]
struct Classification {
    submarine: bool,
    water_vehicle: bool,
}

impl From<Loadout> for Classification {
    fn from(Loadout { kinds }: Loadout) -> Self {
        let submarine = kinds.contains("SUBMARINE");
        let water_vehicle = kinds.contains("VEHICLE")
            && !kinds.contains("INFANTRY")
            && (submarine || kinds.contains("SHIP") || kinds.contains("AMPHIBIOUS"));
        Self {
            submarine,
            water_vehicle,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Category {
    Unit,
    Building,
}

type Objects<'a> = HashMap<u32, (&'a Object, Category)>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Object {
    id: Id,
    template: String,
    name_key: Option<String>,
    faction: String,
    control: Option<String>,
    #[serde(default)]
    yard: bool,
    #[serde(default)]
    deploys_yard: bool,
    deploys_into: Option<Id>,
    #[serde(default)]
    variants: Vec<Id>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Production {
    cost: Option<i32>,
    #[serde(default)]
    products: Vec<Id>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Technologies {
    upgrades: HashMap<String, Vec<Id>>,
    requirements: HashMap<String, Requirements>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Requirements {
    #[serde(default)]
    requires: Vec<Id>,
    upgrade: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Actions {
    #[serde(default)]
    abilities: Vec<Skill>,
    mode: Option<Mode>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Skill {
    id: String,
    label: String,
    target: TargetKind,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Mode {
    normal: String,
    alternate: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Dispatch {
    abilities: HashMap<String, Power>,
    modes: HashMap<String, Toggle>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Power {
    hash: Id,
    #[serde(rename = "type")]
    target_type: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Toggle {
    hash: Id,
}

#[derive(Deserialize)]
struct Protocol {
    id: Id,
    faction: String,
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
    pub(super) fn parse(files: &Resources<'_>) -> Result<Self, String> {
        Ok(Self {
            units: files.read("units")?,
            buildings: files.read("buildings")?,
            production: files.read("production")?,
            technologies: files.read("technologies")?,
            abilities: files.read("abilities")?,
            attacks: files.read("attackLimits")?,
            protocols: files.read("protocols")?,
            modifiers: files.read("modifiers")?,
            weapons: files.read("loadouts")?,
            locale: files.read("locale")?,
            dispatch: files.read("dispatch")?,
        })
    }

    fn check_references(&self, templates: &HashSet<&str>) -> Result<(), String> {
        for key in self
            .production
            .keys()
            .chain(self.technologies.requirements.keys())
            .chain(self.abilities.keys())
            .chain(self.attacks.keys())
        {
            if !templates.contains(key.as_str()) {
                return Err(format!("unknown catalog template {key}"));
            }
        }
        for template in self.dispatch.modes.keys() {
            if !self
                .abilities
                .get(template)
                .is_some_and(|a| a.mode.is_some())
            {
                return Err(format!("unexpected mode dispatch for {template}"));
            }
        }
        let powers: HashSet<_> = self
            .abilities
            .values()
            .flat_map(|a| a.abilities.iter().map(|s| s.id.as_str()))
            .collect();
        for key in self.dispatch.abilities.keys() {
            if !powers.contains(key.as_str()) || key == "unload" {
                return Err(format!("unexpected ability dispatch for {key}"));
            }
        }
        Ok(())
    }

    pub(super) fn index(&self) -> Result<GameCatalog<'_>, String> {
        if self.units.is_empty() || self.buildings.is_empty() || self.protocols.is_empty() {
            return Err("missing objects or protocols".into());
        }
        if self.modifiers.heroic.range < 1.
            || !(0. < self.modifiers.shrink_ray.range && self.modifiers.shrink_ray.range < 1.)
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
        let mut objects = Objects::new();
        let mut templates = HashSet::new();
        for (category, entries) in [
            (Category::Building, &self.buildings),
            (Category::Unit, &self.units),
        ] {
            for object in entries {
                register(object.id)?;
                let id = object.id.0;
                if object.template.is_empty() || !templates.insert(object.template.as_str()) {
                    return Err(format!("invalid or duplicate template at {id:#010X}"));
                }
                objects.insert(id, (object, category));
                for &variant in &object.variants {
                    register(variant)?;
                    catalog.variants.insert(variant.0, id);
                }
            }
        }
        self.check_references(&templates)?;
        for (&id, &(object, category)) in &objects {
            if self.cost(object).is_some_and(|cost| cost < 0) {
                return Err(format!("invalid price at {id:#010X}"));
            }
            match category {
                Category::Building => {
                    catalog
                        .buildings
                        .insert(id, object.building(&objects, self)?);
                }
                Category::Unit => {
                    catalog.units.insert(id, object.unit(&objects, self)?);
                }
            }
            let Some(rule) = self.technologies.requirements.get(&object.template) else {
                continue;
            };
            if !rule.requires.is_empty() {
                let mut requires = Vec::new();
                for &Id(key) in &rule.requires {
                    if key == id
                        || requires.contains(&key)
                        || !objects.get(&key).is_some_and(|&(o, kind)| {
                            kind == Category::Building && o.faction == object.faction
                        })
                    {
                        return Err(format!("invalid prerequisite {key:#010X} at {id:#010X}"));
                    }
                    requires.push(key);
                }
                catalog.requires.insert(id, requires);
            }
            if let Some(key) = &rule.upgrade {
                let any_of = self
                    .technologies
                    .upgrades
                    .get(key)
                    .filter(|v| !v.is_empty())
                    .ok_or_else(|| format!("invalid upgrade {key} at {id:#010X}"))?;
                let choices = any_of.iter().map(|hash| hash.0).collect();
                catalog
                    .upgrades
                    .insert(id, (choices, label(&self.locale.terms, key)?));
            }
        }
        let mut openings = HashSet::new();
        for p in &self.protocols {
            register(p.id)?;
            let name = label(&self.locale.protocols, &format!("{:#010X}", p.id.0))?;
            if !matches!(p.faction.as_str(), "allies" | "soviet" | "japan") {
                return Err(format!("invalid protocol {:#010X}", p.id.0));
            }
            if let Some(key) = &p.opening {
                if p.faction != "allies" || key.is_empty() || !openings.insert(key) {
                    return Err(format!("invalid opening protocol {name}"));
                }
                catalog.opening.push(p.id.0);
            }
            catalog.protocols.insert(
                p.id.0,
                ProtocolDefinition {
                    name,
                    active: p.active,
                    family: p.family,
                    rank: p.rank,
                },
            );
        }
        Ok(catalog)
    }

    fn cost(&self, object: &Object) -> Option<i32> {
        self.production.get(&object.template)?.cost
    }

    fn products(&self, object: &Object) -> &[Id] {
        self.production
            .get(&object.template)
            .map_or(&[], |p| &p.products)
    }

    fn name(&self, object: &Object) -> Result<&str, String> {
        label(
            &self.locale.objects,
            object.name_key.as_deref().unwrap_or(&object.template),
        )
    }
}

impl Object {
    fn building<'a>(
        &self,
        objects: &Objects<'_>,
        data: &'a Source,
    ) -> Result<BuildingDefinition<'a>, String> {
        let id = self.id.0;
        if data.attacks.contains_key(&self.template)
            || self.deploys_yard
            || self.deploys_into.is_some()
            || data.abilities.contains_key(&self.template)
            || !matches!(
                self.faction.as_str(),
                "neutral" | "allies" | "soviet" | "japan"
            )
        {
            return Err(format!("invalid building {id:#010X}"));
        }
        let mut offered = HashSet::new();
        let options = data.products(self);
        let mut products = Vec::with_capacity(options.len());
        for &Id(key) in options {
            let &(product, category) = objects
                .get(&key)
                .filter(|(p, _)| p.faction == self.faction && offered.insert(key))
                .ok_or_else(|| format!("invalid product {key:#010X} at {id:#010X}"))?;
            products.push(ProductionOption {
                template_hash: key,
                base_cost: data
                    .cost(product)
                    .ok_or_else(|| format!("missing price for {key:#010X}"))?,
                structure: category == Category::Building,
            });
        }
        Ok(BuildingDefinition {
            name: data.name(self)?,
            neutral: self.faction == "neutral",
            products,
        })
    }

    fn unit<'a>(
        &self,
        objects: &Objects<'_>,
        data: &'a Source,
    ) -> Result<UnitDefinition<'a>, String> {
        let id = self.id.0;
        let faction = match self.faction.as_str() {
            "allies" => Faction::Allies,
            "japan" => Faction::Japan,
            "soviet" => Faction::Soviet,
            _ => return Err(format!("invalid faction at {id:#010X}")),
        };
        if !self.variants.is_empty() || !data.products(self).is_empty() || self.yard {
            return Err(format!("unexpected building fields at {id:#010X}"));
        }
        let class = data
            .weapons
            .loadouts
            .get(&self.template)
            .ok_or_else(|| format!("missing weapon loadout for {}", self.template))?;
        let actions = data.abilities.get(&self.template);
        let abilities = self.skills(actions.map_or(&[], |a| &a.abilities), data)?;
        if (self.deploys_yard || self.deploys_into.is_some())
            && !abilities
                .iter()
                .any(|a| a.id == "deploy" && a.target == TargetKind::Position)
        {
            return Err(format!("missing position deployment at {id:#010X}"));
        }
        if let Some(Id(key)) = self.deploys_into
            && (self.deploys_yard
                || !objects.get(&key).is_some_and(|&(b, kind)| {
                    kind == Category::Building && !b.yard && b.faction == self.faction
                }))
        {
            return Err(format!(
                "invalid deployment target {key:#010X} at {id:#010X}"
            ));
        }
        let mode = if let Some(m) = actions.and_then(|a| a.mode.as_ref()) {
            let toggle = data
                .dispatch
                .modes
                .get(&self.template)
                .ok_or_else(|| format!("missing mode dispatch for {}", self.template))?;
            Some(ToggleMode {
                normal: label(&data.locale.terms, &m.normal)?,
                alternate: label(&data.locale.terms, &m.alternate)?,
                power_hash: toggle.hash.0,
            })
        } else {
            None
        };
        let mut primary = None;
        let mut alternate = None;
        if let Some(attack) = data.attacks.get(&self.template) {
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
            name: data.name(self)?,
            faction,
            submarine: class.submarine,
            water_vehicle: class.water_vehicle,
            mode,
            primary,
            alternate,
            abilities,
        })
    }

    fn skills<'a>(
        &self,
        skills: &'a [Skill],
        data: &'a Source,
    ) -> Result<Vec<Ability<'a>>, String> {
        let mut seen = HashSet::new();
        let mut abilities = Vec::with_capacity(skills.len());
        for skill in skills {
            let id = &skill.id;
            let target = skill.target;
            if id.is_empty() || !seen.insert(id) {
                return Err(format!(
                    "invalid or duplicate ability {id} on {}",
                    self.template
                ));
            }
            let power = data
                .dispatch
                .abilities
                .get(id)
                .map(|p| (p.hash.0, p.target_type));
            let valid = if id == "unload" {
                target == TargetKind::None && power.is_none()
            } else {
                matches!(
                    (target, power),
                    (TargetKind::None, Some((_, 4)))
                        | (TargetKind::Position, Some((_, 0 | 1 | 3)))
                        | (
                            TargetKind::EnemyVehicle | TargetKind::Infantry,
                            Some((_, 2))
                        )
                )
            };
            if !valid {
                return Err(format!("invalid dispatch for {id} on {}", self.template));
            }
            abilities.push(Ability {
                id,
                label: label(&data.locale.terms, &skill.label)?,
                target,
                #[cfg(any(windows, test))]
                dispatch: match power {
                    Some((hash, target_type)) => AbilityDispatch::Power { hash, target_type },
                    None => AbilityDispatch::Unload,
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
            heroic_range: data.modifiers.heroic.range,
            shrunk_range: data.modifiers.shrink_ray.range,
        })
    }
}
