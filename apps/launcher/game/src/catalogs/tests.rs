use super::{catalog, initialize_catalog, loader::Source, production, units};

// Deliberately declare the producer before its product. Cross-references must
// resolve independently of input order, including JSON-escaped labels.
const GAME: &str = r#"{
    "veterancy":{"heroicRange":1.25}, "shrinkRay":{"range":0.5},
    "objects":[
        {"id":"0x00000001","name":"Factory","template":"factory","category":"building",
         "faction":"allies","variants":["0x00000003"],"products":["0x00000002"]},
        {"id":"0x00000002","name":"\u5355\u4f4d","template":"tank","category":"unit",
         "faction":"allies","cost":950,"requires":["0x00000001"],"attack":{"range":150,"air":null},
         "abilities":[{"id":"deploy","label":"Deploy","target":"position","hash":"0x00000009","type":1}]}
    ],
    "protocols":[{"id":"0x00000004","name":"Protocol","faction":"allies","family":0,"rank":0,"active":false}]
}"#;
const WEAPONS: &str = r#"{"loadouts":{"tank":{"kindOf":["VEHICLE","AMPHIBIOUS"]}}}"#;

#[test]
fn isolated_index_resolves_forward_references_and_projects_classification() {
    let source = Source::parse(GAME).unwrap();
    let data = source.index(WEAPONS).unwrap();
    let unit = &data.units[&2];
    assert_eq!(unit.name, "单位");
    assert!(unit.water_vehicle && !unit.submarine);
    assert_eq!(data.requires[&2], [1]);
    let product = data.buildings[&data.variants[&3]].products[0];
    assert_eq!(
        (product.template_hash, product.base_cost, product.structure),
        (2, 950, false)
    );
}

#[test]
fn invalid_inputs_fail_before_publishing_the_catalog() {
    for (old, new, expected) in [
        ("0x00000004", "0x00000003", "duplicate catalog ID"),
        ("0x00000004", "0x+1234567", "invalid catalog ID"),
        ("0x00000004", "0x000000af", "invalid catalog ID"),
        ("0x00000004", "0x00000000", "invalid catalog ID"),
        (r#""name":"Protocol""#, r#""name":"""#, "invalid protocol"),
        (
            r#""variants":["0x00000003"]"#,
            r#""requires":["0x00000001"]"#,
            "invalid prerequisite",
        ),
        (
            r#""products":["0x00000002"]"#,
            r#""products":["0x00000005"]"#,
            "invalid product",
        ),
        (
            r#""requires":["0x00000001"]"#,
            r#""requires":["0x00000002"]"#,
            "invalid prerequisite",
        ),
        (r#""type":1"#, r#""type":2"#, "invalid dispatch"),
        (r#""range":150"#, r#""range":0"#, "invalid weapon limits"),
        (r#""cost":950"#, r#""cost":null"#, "missing price"),
    ] {
        let error = Source::parse(&GAME.replace(old, new))
            .and_then(|source| source.index(WEAPONS).map(|_| ()))
            .expect_err("invalid fixture accepted");
        assert!(error.contains(expected), "{error}");
    }
    let source = Source::parse(GAME).unwrap();
    assert!(
        matches!(source.index(r#"{"loadouts":{}}"#), Err(message) if message.contains("missing weapon loadout"))
    );
    assert!(matches!(source.index("{}"), Err(message) if message.contains("weapon-catalog.json")));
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
