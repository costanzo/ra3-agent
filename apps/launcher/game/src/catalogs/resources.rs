//! Only embed the files used by this launcher. The manifest must agree with
//! these paths so a profile change cannot silently load the previous build.
use serde::{Deserialize, de::DeserializeOwned};
use std::collections::HashMap;

pub(super) const MANIFEST: &str = include_str!("../../../../../game-data/manifest.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    game_version: String,
    source_revision: String,
    default_locale: String,
    catalog: HashMap<String, String>,
    locales: HashMap<String, String>,
    dispatch: String,
}

pub(super) struct Resources<'a> {
    files: HashMap<&'static str, (&'static str, &'a str)>,
}

impl<'a> Resources<'a> {
    pub(super) fn open(json: &str) -> Result<Self, String> {
        let manifest: Manifest =
            serde_json::from_str(json).map_err(|e| format!("manifest.json: {e}"))?;
        if manifest.schema_version != 1 || manifest.game_version != "steam_tuc_112" {
            return Err(format!(
                "manifest.json: unsupported schema {} or game {}",
                manifest.schema_version, manifest.game_version
            ));
        }
        if manifest.default_locale != "zh-CN" {
            return Err("manifest.json: expected zh-CN as the default locale".into());
        }
        if manifest.source_revision.len() != 40
            || !manifest
                .source_revision
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err("manifest.json: invalid sourceRevision".into());
        }
        let mut files = HashMap::new();
        macro_rules! bind {
            ($key:literal, $path:literal, $declared:expr) => {{
                if $declared != Some($path) {
                    return Err(format!("manifest.json: expected {} at {}", $key, $path));
                }
                let json = include_str!(concat!("../../../../../game-data/", $path));
                files.insert($key, ($path, json));
            }};
            ($key:literal, $path:literal) => {
                bind!($key, $path, manifest.catalog.get($key).map(String::as_str))
            };
        }
        bind!("units", "catalog/units.json");
        bind!("buildings", "catalog/buildings.json");
        bind!("production", "catalog/production.json");
        bind!("technologies", "catalog/technologies.json");
        bind!("abilities", "catalog/abilities.json");
        bind!("attackLimits", "catalog/attack-limits.json");
        bind!("protocols", "catalog/protocols.json");
        bind!("modifiers", "catalog/modifiers.json");
        bind!("loadouts", "catalog/loadouts.json");
        bind!(
            "locale",
            "localization/zh-CN.json",
            manifest
                .locales
                .get(&manifest.default_locale)
                .map(String::as_str)
        );
        bind!(
            "dispatch",
            "profiles/steam_tuc_112/dispatch.json",
            Some(manifest.dispatch.as_str())
        );
        Ok(Self { files })
    }

    pub(super) fn read<T: DeserializeOwned>(&self, key: &str) -> Result<T, String> {
        let (path, json) = self
            .files
            .get(key)
            .ok_or_else(|| format!("missing resource {key}"))?;
        serde_json::from_str(json).map_err(|e| format!("{path}: {e}"))
    }

    #[cfg(test)]
    pub(super) fn replace(&mut self, key: &str, json: &'a str) {
        self.files.get_mut(key).unwrap().1 = json;
    }
}
