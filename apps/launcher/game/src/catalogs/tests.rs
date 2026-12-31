use super::{
    catalog, initialize_catalog,
    loader::Source,
    production,
    resources::{MANIFEST, Resources},
    units,
};
use crate::model::AbilityDispatch;

// The producer references a unit from another file, whose name is a shared,
// JSON-escaped family label. No domain must depend on another's record order.
const FIXTURE: &[(&str, &str)] = &[
    (
        "buildings",
        r#"[{"id":"0x00000001","template":"factory","faction":"allies","variants":["0x00000003"]}]"#,
    ),
    (
        "units",
        r#"[{"id":"0x00000002","template":"tank","nameKey":"family","faction":"allies"}]"#,
    ),
    (
        "production",
        r#"{"factory":{"products":["0x00000002"]},"tank":{"cost":950}}"#,
    ),
    (
        "technologies",
        r#"{"upgrades":{"level2":["0x00000005"]},"requirements":{"tank":{"requires":["0x00000001"],"upgrade":"level2"}}}"#,
    ),
    ("attackLimits", r#"{"tank":{"range":150,"air":null}}"#),
    (
        "abilities",
        r#"{"tank":{"abilities":[{"id":"deploy","label":"deploy_hub","target":"position"}],"mode":{"normal":"a","alternate":"b"}}}"#,
    ),
    (
        "dispatch",
        r#"{"abilities":{"deploy":{"hash":"0x00000009","type":1}},"modes":{"tank":{"hash":"0x00000010"}}}"#,
    ),
    (
        "protocols",
        r#"[{"id":"0x00000004","faction":"allies","family":0,"rank":0,"active":false}]"#,
    ),
    (
        "locale",
        r#"{"objects":{"factory":"Factory","family":"\u5355\u4f4d"},"protocols":{"0x00000004":"Protocol"},"terms":{"deploy_hub":"Deploy","a":"Main","b":"Alternate","level2":"Upgrade"}}"#,
    ),
    (
        "modifiers",
        r#"{"Unit_Heroic":{"range":1.25},"AttributeMod_AlliedSupportAircraftShrinkRay":{"range":0.5}}"#,
    ),
    (
        "loadouts",
        r#"{"loadouts":{"tank":{"kindOf":["VEHICLE","AMPHIBIOUS"]}}}"#,
    ),
];

fn fixture<'a>() -> Resources<'a> {
    let mut files = Resources::open(MANIFEST).unwrap();
    for &(key, json) in FIXTURE {
        files.replace(key, json);
    }
    files
}

#[test]
fn isolated_index_resolves_forward_references_and_projects_classification() {
    let source = Source::parse(&fixture()).unwrap();
    let data = source.index().unwrap();
    let unit = &data.units[&2];
    assert_eq!(unit.name, "单位");
    assert!(unit.water_vehicle && !unit.submarine);
    assert_eq!(unit.abilities[0].label, "Deploy");
    assert!(matches!(
        unit.abilities[0].dispatch,
        AbilityDispatch::Power {
            hash: 9,
            target_type: 1
        }
    ));
    let mode = unit.mode.unwrap();
    assert_eq!(
        (mode.normal, mode.alternate, mode.power_hash),
        ("Main", "Alternate", 16)
    );
    let limits = unit.primary.as_ref().unwrap();
    assert_eq!((limits.heroic_range, limits.shrunk_range), (1.25, 0.5));
    assert_eq!(data.requires[&2], [1]);
    assert_eq!(data.upgrades[&2], (vec![5], "Upgrade"));
    assert_eq!(data.protocols[&4].name, "Protocol");
    let product = data.buildings[&data.variants[&3]].products[0];
    assert_eq!(
        (product.template_hash, product.base_cost, product.structure),
        (2, 950, false)
    );
}

#[test]
fn manifest_must_match_the_embedded_profile() {
    let original: serde_json::Value = serde_json::from_str(MANIFEST).unwrap();
    for (path, invalid) in [
        ("/schemaVersion", serde_json::json!(2)),
        ("/gameVersion", serde_json::json!("unknown")),
        ("/sourceRevision", serde_json::json!("latest")),
        ("/defaultLocale", serde_json::json!("en-US")),
        (
            "/locales/zh-CN",
            serde_json::json!("localization/en-US.json"),
        ),
        (
            "/catalog/production",
            serde_json::json!("catalog/units.json"),
        ),
        (
            "/dispatch",
            serde_json::json!("profiles/unknown/dispatch.json"),
        ),
    ] {
        let mut manifest = original.clone();
        *manifest.pointer_mut(path).unwrap() = invalid;
        assert!(
            matches!(Resources::open(&manifest.to_string()), Err(e) if e.contains("manifest.json")),
            "{path}"
        );
    }
}

#[test]
fn invalid_inputs_fail_before_publishing_the_catalog() {
    for (key, old, new, expected) in [
        (
            "protocols",
            "0x00000004",
            "0x00000003",
            "duplicate catalog ID",
        ),
        (
            "protocols",
            "0x00000004",
            "0x+1234567",
            "invalid catalog ID",
        ),
        (
            "protocols",
            "0x00000004",
            "0x000000af",
            "invalid catalog ID",
        ),
        (
            "protocols",
            "0x00000004",
            "0x00000000",
            "invalid catalog ID",
        ),
        ("locale", "Protocol", "", "missing translation"),
        ("locale", "deploy_hub", "missing", "missing translation"),
        ("units", "family", "missing", "missing translation"),
        ("units", "tank", "factory", "duplicate template"),
        (
            "technologies",
            "0x00000001",
            "0x00000002",
            "invalid prerequisite",
        ),
        ("technologies", "level2", "missing", "invalid upgrade"),
        (
            "technologies",
            "tank",
            "missing",
            "unknown catalog template",
        ),
        ("production", "0x00000002", "0x00000005", "invalid product"),
        ("production", "950", "null", "missing price"),
        ("dispatch", r#""type":1"#, r#""type":2"#, "invalid dispatch"),
        (
            "dispatch",
            "deploy",
            "unused",
            "unexpected ability dispatch",
        ),
        (
            "dispatch",
            r#""deploy":{"hash":"0x00000009","type":1}"#,
            "",
            "invalid dispatch",
        ),
        (
            "dispatch",
            r#""tank":{"hash":"0x00000010"}"#,
            "",
            "missing mode dispatch",
        ),
        ("dispatch", "tank", "unused", "unexpected mode dispatch"),
        (
            "abilities",
            r#""id":"deploy""#,
            r#""id":"deploy","hash":"0x00000009""#,
            "unknown field",
        ),
        ("attackLimits", "150", "0", "invalid weapon limits"),
        ("modifiers", "1.25", "0.75", "invalid range modifiers"),
        ("loadouts", "tank", "missing", "missing weapon loadout"),
        ("loadouts", "loadouts", "missing", "loadouts.json"),
    ] {
        let json = FIXTURE
            .iter()
            .find(|(name, _)| *name == key)
            .unwrap()
            .1
            .replacen(old, new, 1);
        let mut files = fixture();
        files.replace(key, &json);
        let error = Source::parse(&files)
            .and_then(|source| source.index().map(|_| ()))
            .expect_err("invalid fixture accepted");
        assert!(error.contains(expected), "{key} {old}: {error}");
    }
}

#[test]
fn embedded_catalog_is_reused_for_every_frame_and_variant() {
    initialize_catalog().unwrap();
    assert!(std::ptr::eq(catalog(), catalog()));
    assert_eq!(units::name(0x07B9_1527), Some("守护者坦克"));
    let standard = production::options(0x8209_C058);
    assert!(
        standard
            .iter()
            .any(|p| p.template_hash == 0x07B9_1527 && p.base_cost == 950)
    );
    for variant in [0x3DC8_001A, 0x5B66_BA3F, 0x3C9F_FD45] {
        assert!(std::ptr::eq(standard, production::options(variant)));
    }
}
