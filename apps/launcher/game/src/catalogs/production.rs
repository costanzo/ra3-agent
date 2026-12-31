//! Production options from the RA3 Mod SDK command sets, keyed by Steam template hash.

use super::buildings;
#[cfg(test)]
use super::buildings::ALLIED_REFINERY;
use crate::model::{ProductionOffer, ProductionOption, UpgradeRequirement};
use std::collections::{HashMap, HashSet};

pub(crate) const ALLIED_TECH2: u32 = 0xB0AD_E8C1;
pub(crate) const ALLIED_TECH3: u32 = 0xC286_8D5F;

pub(crate) fn options(id: u32) -> &'static [ProductionOption] {
    super::catalog()
        .buildings
        .get(&buildings::canonical_id(id))
        .map_or(&[], |building| &building.products)
}

fn required_structures(id: u32) -> &'static [u32] {
    super::catalog()
        .requires
        .get(&id)
        .map_or(&[], Vec::as_slice)
}

pub(crate) fn required_upgrade(id: u32) -> Option<(&'static [u32], &'static str)> {
    let (ids, label) = super::catalog().upgrades.get(&id)?;
    Some((ids, label))
}

pub(crate) fn offers(
    options: &[ProductionOption],
    ready: Option<bool>,
    mut has_upgrade: impl FnMut(u32) -> Option<bool>,
) -> Vec<ProductionOffer> {
    let mut cache = HashMap::new();
    options
        .iter()
        .map(|&option| {
            let upgrade = match required_upgrade(option.template_hash) {
                None => UpgradeRequirement::NotRequired,
                Some(_) if ready != Some(true) => UpgradeRequirement::Unknown,
                Some((ids, label)) => {
                    let mut result = UpgradeRequirement::Missing(label);
                    for &id in ids {
                        match cache.entry(id).or_insert_with(|| has_upgrade(id)) {
                            Some(true) => {
                                result = UpgradeRequirement::Met;
                                break;
                            }
                            None => result = UpgradeRequirement::Unknown,
                            Some(false) => {}
                        }
                    }
                    result
                }
            };
            ProductionOffer {
                option,
                producer_ready: ready,
                upgrade,
                missing_structures: vec![],
            }
        })
        .collect()
}

#[derive(Default)]
pub(crate) struct CompletedStructures(HashSet<u32>);

impl CompletedStructures {
    pub(crate) fn insert(&mut self, template: u32) {
        self.0.insert(buildings::canonical_id(template));
    }

    pub(crate) fn missing_for(&self, template: u32) -> Vec<u32> {
        required_structures(template)
            .iter()
            .copied()
            .filter(|id| !self.0.contains(id))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tech_readings_distinguish_unknown_missing_and_any_matching_upgrade() {
        let tank = [ProductionOption {
            template_hash: 0x07B9_1527,
            base_cost: 950,
            structure: false,
        }];
        for (ready, tech2, tech3, expected, enabled) in [
            (Some(true), None, Some(true), UpgradeRequirement::Met, true),
            (
                Some(true),
                Some(false),
                None,
                UpgradeRequirement::Unknown,
                false,
            ),
            (Some(false), None, None, UpgradeRequirement::Unknown, false),
            (None, None, None, UpgradeRequirement::Unknown, false),
        ] {
            let data = offers(&tank, ready, |id| {
                assert_eq!(ready, Some(true));
                if id == ALLIED_TECH2 { tech2 } else { tech3 }
            });
            assert_eq!(data[0].upgrade, expected);
            assert_eq!(data[0].disabled_reason().is_none(), enabled);
        }
        let missing = offers(&tank, Some(true), |_| Some(false));
        assert!(matches!(missing[0].upgrade, UpgradeRequirement::Missing(_)));
        assert_eq!(
            missing[0].disabled_reason().as_deref(),
            Some("需要二级盟军许可")
        );
        let factory = options(0xA689B39A);
        let mut seen = HashSet::new();
        let statuses = offers(factory, Some(true), |id| {
            assert!(seen.insert(id));
            Some(id == 0x17C0F29C)
        });
        assert_eq!(
            statuses
                .iter()
                .find(|o| o.option.template_hash == 0x6E8C5FFF)
                .unwrap()
                .upgrade,
            UpgradeRequirement::Met
        );
        assert!(matches!(
            statuses
                .iter()
                .find(|o| o.option.template_hash == 0x59908E62)
                .unwrap()
                .upgrade,
            UpgradeRequirement::Missing(_)
        ));
    }

    #[test]
    fn every_producer_option_and_prerequisite_resolves_in_the_catalogs() {
        for producer in [
            0x61A093F6, 0x5B3008B7, 0x509BD329, 0x7848F598, 0x8209C058, 0xC16FF13F, 0xA01D437D,
            0xD25BB962, 0x80D4EA1E, 0x6E1ABB35, 0xD50C222E, 0x356FA3A9, 0x04F32965, 0x263DA9AF,
            0xA689B39A,
        ] {
            assert!(
                buildings::name(producer).is_some(),
                "producer {producer:#x}"
            );
            assert!(!options(producer).is_empty(), "producer {producer:#x}");
            for &option in options(producer) {
                assert!(option.name().is_some(), "option {option:?}");
                for &id in required_structures(option.template_hash) {
                    assert_eq!(buildings::canonical_id(id), id);
                    assert!(buildings::name(id).is_some(), "prerequisite {id:#x}");
                }
            }
        }
    }

    #[test]
    fn producer_variants_offer_the_same_options() {
        for (variant, canonical) in [
            (0xECFE8555, 0x61A093F6),
            (0x3A752092, 0xA01D437D),
            (0x144D8BAC, 0xA689B39A),
        ] {
            assert_eq!(buildings::canonical_id(variant), canonical);
            assert_eq!(buildings::name(variant), buildings::name(canonical));
            assert!(
                options(variant)
                    .iter()
                    .map(|o| o.template_hash)
                    .eq(options(canonical).iter().map(|o| o.template_hash))
            );
        }
    }

    #[test]
    fn prerequisites_accept_variants_and_require_all_buildings_of_the_right_faction() {
        let mut completed = CompletedStructures::default();
        let allied_tech_center = 0xCA9257EB;
        completed.insert(0xA6449D0A); // Soviet refinery
        assert_eq!(
            completed.missing_for(allied_tech_center),
            vec![0x5B3008B7, ALLIED_REFINERY]
        );
        completed.insert(0x02463532); // Allied airfield variant
        assert_eq!(
            completed.missing_for(allied_tech_center),
            vec![ALLIED_REFINERY]
        );
        completed.insert(0xD28A8AB1); // Allied refinery variant
        assert!(completed.missing_for(allied_tech_center).is_empty());
    }
}
