//! Compile the same static game catalog used by the public SDK. No Node dependency for Cargo.
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    path::PathBuf,
};

#[derive(Deserialize)]
struct Catalog {
    veterancy: Veterancy,
    #[serde(rename = "shrinkRay")]
    shrink_ray: ShrinkRay,
    objects: Vec<Object>,
    protocols: Vec<Protocol>,
}

#[derive(Deserialize)]
struct ShrinkRay {
    range: f64,
}

#[derive(Deserialize)]
struct Veterancy {
    #[serde(rename = "heroicRange")]
    heroic_range: f64,
}

#[derive(Deserialize)]
struct Object {
    id: String,
    template: String,
    name: String,
    faction: String,
    category: String,
    control: Option<String>,
    #[serde(default)]
    yard: bool,
    #[serde(default, rename = "deploysYard")]
    deploys_yard: bool,
    #[serde(rename = "deploysInto")]
    deploys_into: Option<String>,
    cost: Option<i32>,
    #[serde(default)]
    variants: Vec<String>,
    #[serde(default)]
    products: Vec<String>,
    #[serde(default)]
    requires: Vec<String>,
    upgrade: Option<Upgrade>,
    #[serde(default)]
    abilities: Vec<Ability>,
    attack: Option<Attack>,
    mode: Option<Mode>,
}

#[derive(Deserialize)]
struct WeaponCatalog {
    loadouts: BTreeMap<String, Loadout>,
}

#[derive(Deserialize)]
struct Loadout {
    #[serde(rename = "kindOf")]
    kinds: HashSet<String>,
}

#[derive(Deserialize)]
struct Upgrade {
    #[serde(rename = "anyOf")]
    any_of: Vec<String>,
    label: String,
}

#[derive(Deserialize)]
struct Ability {
    id: String,
    label: String,
    target: String,
    hash: Option<String>,
    #[serde(rename = "type")]
    target_type: Option<u32>,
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

impl Weapon {
    fn limits(&self, air_only: bool, vehicle: bool) -> String {
        let ground = self.weapon_range.unwrap_or(self.range);
        let air = self.weapon_air.or(self.air);
        let minimum = u32::from(self.minimum_range);
        assert!(self.range > 0 && ground > 0 && minimum <= ground);
        assert!(!air_only || self.air.is_some());
        assert!(self.weapon_air.is_none() || self.air.is_some());
        assert!(self.air != Some(0) && air.is_none_or(|n| n > 0 && minimum <= n));
        format!(
            "WeaponLimits {{ ground:({},{}), air:{:?}, minimum:{}, air_only:{air_only}, vehicle:{vehicle} }}",
            self.range,
            ground,
            self.air.zip(air),
            self.minimum_range
        )
    }
}

#[derive(Deserialize)]
struct Mode {
    normal: String,
    alternate: String,
    hash: String,
}

#[derive(Deserialize)]
struct Protocol {
    id: String,
    faction: String,
    name: String,
    active: bool,
    family: u8,
    rank: u8,
    opening: Option<String>,
}

fn hash(id: &str) -> &str {
    assert!(
        id.len() == 10
            && id.starts_with("0x")
            && id[2..]
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'A'..=b'F')),
        "invalid template {id}"
    );
    id
}

fn emit(name: &str, source: String) {
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join(format!("{name}.rs")),
        source,
    )
    .unwrap();
}

fn main() {
    let path = "../../../contracts/game-catalog.json";
    let weapon_path = "../../../contracts/weapon-catalog.json";
    println!("cargo:rerun-if-changed={path}");
    println!("cargo:rerun-if-changed={weapon_path}");
    let data: Catalog = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let catalog: WeaponCatalog =
        serde_json::from_str(&fs::read_to_string(weapon_path).unwrap()).unwrap();
    let objects: BTreeMap<_, _> = data.objects.iter().map(|o| (hash(&o.id), o)).collect();
    let mut ids = HashSet::new();
    let mut units = String::new();
    let mut submarines = String::new();
    let mut water_vehicles = String::new();
    let mut variants = String::new();
    let mut buildings = String::new();
    let mut neutral = String::new();
    let mut production = String::new();
    let mut requires = String::new();
    let mut upgrades = String::new();
    let mut abilities = String::new();
    let mut modes = String::new();
    let mut weapons = String::new();
    let mut alternates = String::new();
    let heroic_range = data.veterancy.heroic_range;
    assert!(heroic_range.is_finite() && heroic_range >= 1.);
    let shrunk_range = data.shrink_ray.range;
    assert!(shrunk_range > 0. && shrunk_range < 1.);
    for obj in &data.objects {
        let id = &obj.id;
        assert!(ids.insert(id), "duplicate {id}");
        for variant in &obj.variants {
            assert_eq!(obj.category, "building", "invalid variant {variant}");
            assert!(ids.insert(variant), "duplicate {variant}");
            variants += &format!("{}=>{id},", hash(variant));
        }
    }
    for (&id, obj) in &objects {
        let name = &obj.name;
        if obj.category == "unit" {
            let faction = match obj.faction.as_str() {
                "allies" => "Allies",
                "japan" => "Japan",
                "soviet" => "Soviet",
                _ => panic!("missing faction {id}"),
            };
            units += &format!("({id},{name:?},{faction}),");
            let kinds = &catalog.loadouts[&obj.template].kinds;
            if kinds.contains("SUBMARINE") {
                submarines += &format!("{id},");
            }
            if kinds.contains("VEHICLE")
                && !kinds.contains("INFANTRY")
                && ["SHIP", "AMPHIBIOUS", "SUBMARINE"]
                    .iter()
                    .any(|k| kinds.contains(*k))
            {
                water_vehicles += &format!("{id},");
            }
        } else {
            assert_eq!(obj.category, "building");
            let rows = if obj.faction == "neutral" {
                &mut neutral
            } else {
                &mut buildings
            };
            rows.push_str(&format!("{id}=>Some({name:?}),"));
        }
        if obj.deploys_yard || obj.deploys_into.is_some() {
            assert!(
                obj.category == "unit"
                    && obj
                        .abilities
                        .iter()
                        .any(|skill| skill.id == "deploy" && skill.target == "position"),
                "missing position deployment at {id}"
            );
        }
        if let Some(target) = &obj.deploys_into {
            assert!(
                !obj.deploys_yard
                    && objects.get(target.as_str()).is_some_and(|b| {
                        b.category == "building" && !b.yard && b.faction == obj.faction
                    }),
                "invalid deployment target {target} at {id}"
            );
        }
        if !obj.products.is_empty() {
            assert_eq!(obj.category, "building", "invalid producer {id}");
            let mut offered = HashSet::new();
            production += &format!("{id}=>const {{ &[");
            for product in &obj.products {
                assert!(
                    offered.insert(product),
                    "duplicate product {product} at {id}"
                );
                let entry = objects[product.as_str()];
                assert_eq!(
                    entry.faction, obj.faction,
                    "invalid product {product} at {id}"
                );
                let price = entry.cost.expect("product needs a cost");
                assert!(price >= 0, "negative price {product}");
                let ctor = if entry.category == "unit" {
                    "unit"
                } else {
                    "structure"
                };
                production += &format!("{ctor}({product},{price}),");
            }
            production += "] },";
        }
        if !obj.requires.is_empty() {
            for prereq in &obj.requires {
                assert_eq!(objects[prereq.as_str()].category, "building");
            }
            requires += &format!("{id}=>&[{}],", obj.requires.join(","));
        }
        if let Some(tech) = &obj.upgrade {
            assert!(!tech.any_of.is_empty(), "empty prerequisite at {id}");
            for key in &tech.any_of {
                hash(key);
            }
            upgrades += &format!(
                "{id}=>Some((&[{}],{:?})),",
                tech.any_of.join(","),
                tech.label
            );
        }
        if let Some(attack) = &obj.attack {
            assert_eq!(obj.category, "unit");
            let vehicle = obj.control.as_deref() == Some("vehicle");
            if let Some(mode) = &obj.mode {
                alternates += &format!("{id}=>Some({:?}),", mode.alternate);
                let alternate = attack.alternate.as_ref().map_or_else(
                    || "None".to_owned(),
                    |w| format!("Some({})", w.limits(attack.air_only, vehicle)),
                );
                weapons += &format!("({id},true)=>{alternate},");
            } else {
                assert!(attack.alternate.is_none(), "missing weapon mode at {id}");
            }
            weapons += &format!(
                "({id},_)=>Some({}),",
                attack.normal.limits(attack.air_only, vehicle)
            );
        }
        if let Some(mode) = &obj.mode {
            modes += &format!(
                "{id}=>Some(ToggleMode{{normal:{:?},alternate:{:?},power_hash:{}}}),",
                mode.normal,
                mode.alternate,
                hash(&mode.hash)
            );
        }
        if !obj.abilities.is_empty() {
            abilities += &format!("{id}=>const {{ &[");
            let mut names = HashSet::new();
            for skill in &obj.abilities {
                assert!(names.insert(&skill.id), "duplicate ability at {id}");
                if skill.id == "unload" {
                    assert_eq!(skill.target, "none");
                    abilities += &format!(
                        "Ability {{id:{:?},label:{:?},target:TargetKind::None,dispatch:Dispatch::Unload}},",
                        skill.id, skill.label
                    );
                    continue;
                }
                let target = match skill.target.as_str() {
                    "none" => "None",
                    "position" => "Position",
                    "enemy_vehicle" => "EnemyVehicle",
                    "infantry" => "Infantry",
                    _ => panic!("unknown target {id}"),
                };
                abilities += &format!(
                    "power({:?},{:?},TargetKind::{target},{},{}),",
                    skill.id,
                    skill.label,
                    hash(skill.hash.as_ref().unwrap()),
                    skill.target_type.unwrap()
                );
            }
            abilities += "] },";
        }
    }
    emit(
        "units",
        format!(
            "
            const TEMPLATES: &[(u32,&str,Faction)]=&[{units}];
            pub(crate) const SUBMARINES: &[u32]=&[{submarines}];
            const WATER_VEHICLES: &[u32]=&[{water_vehicles}];
        "
        ),
    );
    emit("buildings",format!("
        pub(crate) fn canonical_id(id:u32)->u32 {{ match id {{ {variants} _=>id }} }}
        pub(crate) fn map_name(id:u32)->Option<&'static str> {{ match canonical_id(id) {{ {neutral} _=>None }} }}
        pub(crate) fn name(id:u32)->Option<&'static str> {{ match canonical_id(id) {{ {buildings} _=>map_name(id) }} }}
    "));
    emit("production",format!("
        pub(crate) fn options(id:u32)->&'static [ProductionOption] {{ match buildings::canonical_id(id) {{ {production} _=>&[] }} }}
        fn required_structures(id:u32)->&'static [u32] {{ match id {{ {requires} _=>&[] }} }}
        pub(crate) fn required_upgrade(id:u32)->Option<(&'static [u32],&'static str)> {{ match id {{ {upgrades} _=>None }} }}
    "));
    emit(
        "ranges",
        format!(
            "
        const HEROIC_RANGE:f64 = {heroic_range:?};
        const SHRUNK_RANGE:f64 = {shrunk_range:?};
        fn weapon_limits(id:u32, alternate:bool)->Option<WeaponLimits> {{ match (id, alternate) {{ {weapons} _=>None }} }}
        pub fn alternate_weapon_label(id:u32)->Option<&'static str> {{ match id {{ {alternates} _=>None }} }}
    "
        ),
    );
    emit(
        "modes",
        format!(
            "pub(super) fn toggle_mode(id:u32)->Option<ToggleMode> {{ match id {{ {modes} _=>None }} }}"
        ),
    );
    emit(
        "abilities",
        format!(
            "pub(crate) fn for_unit(id:u32)->&'static [Ability] {{ match id {{ {abilities} _=>&[] }} }}"
        ),
    );
    let mut protocols = String::new();
    let mut opening = Vec::new();
    for p in &data.protocols {
        let id = hash(&p.id);
        assert!(ids.insert(&p.id), "duplicate protocol {id}");
        if p.opening.is_some() {
            assert_eq!(p.faction, "allies", "invalid opening protocol {id}");
            opening.push(id);
        }
        protocols += &format!(
            "{id}=>Some(ProtocolDefinition{{name:{:?},active:{},family:{},rank:{}}}),",
            p.name, p.active, p.family, p.rank
        );
    }
    emit("protocols",format!("
        pub(crate) const ALLIED_OPENING:[u32;{}]=[{}];
        pub(crate) fn definition(id:u32)->Option<ProtocolDefinition> {{ match id {{ {protocols} _=>None }} }}
    ",opening.len(),opening.join(",")));
}
