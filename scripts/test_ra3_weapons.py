"""Run with python -B -m unittest discover -s scripts -p test_ra3_weapons.py."""

from importlib import import_module
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ra3_catalog import DATA_DIR, catalog_path, load_manifest, write_catalog
from ra3_weapons import load_weapons


class WeaponTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.data = self.root / "GlobalData"
        self.data.mkdir()
        (self.data / "GlobalDefines.xml").write_text(
            '<AssetDeclaration><Defines><Define name="DISTANCE" value="350.0" /></Defines></AssetDeclaration>'
        )

    def load(self, declarations):
        (self.data / "Weapon.xml").write_text(
            '<AssetDeclaration xmlns="uri:ea.com:eala:asset" xmlns:xai="uri:ea.com:eala:asset:instance">'
            + declarations + '</AssetDeclaration>'
        )
        return load_weapons(self.root)

    def test_variant_replaces_payload_but_inherits_range_and_timing(self):
        weapons = self.load("""
            <Defines><Define name="UNLIMITED" value="0" /></Defines>
            <WeaponTemplate id="base" AttackRange="=$DISTANCE" MinimumAttackRange="50" ClipSize="=$UNLIMITED">
                <FiringDuration MinSeconds=".1s" MaxSeconds="250ms" />
                <Nuggets><DamageNugget id="hit" Damage="30" DamageType="CANNON" /></Nuggets>
            </WeaponTemplate>
            <WeaponTemplate id="partial" inheritFrom="base">
                <Nuggets><DamageNugget id="hit" Radius="10" /></Nuggets>
            </WeaponTemplate>
            <WeaponTemplate id="new" inheritFrom="partial" RequiredAntiMask="ANTI_AIRBORNE_VEHICLE">
                <IncompatibleAttributeModifier>Garrisoned</IncompatibleAttributeModifier>
                <Nuggets xai:joinAction="Replace">
                    <ProjectileNugget WarheadTemplate="missile" />
                    <ProjectileNugget WarheadTemplate="missile" />
                </Nuggets>
            </WeaponTemplate>
            <WeaponTemplate id="missile"><Nuggets>
                <DamageNugget Damage="40" DamageType="ROCKET"><RequiredUpgrade>tech</RequiredUpgrade></DamageNugget>
            </Nuggets></WeaponTemplate>
        """)
        self.assertNotIn("radius", weapons["base"]["damage"][0])
        self.assertEqual(weapons["partial"]["damage"][0],
                         dict(source="partial", mechanism="DamageNugget", value=30, type="CANNON", radius=10))
        new = weapons["new"]
        self.assertEqual((new["range"], new["minRange"], new["clip"]), (350, 50, 0))
        self.assertEqual(new["timings"], {"firing": [0.1, 0.25]})
        self.assertEqual(new["targets"], ["ANTI_AIRBORNE_VEHICLE"])
        self.assertEqual(new["incompatibleModifiers"], ["Garrisoned"])
        self.assertEqual(new["damage"], [
            dict(source="missile", mechanism="DamageNugget", value=40, type="ROCKET", requiredUpgrade="tech")
        ] * 2)

    def test_delayed_projectile_preserves_per_effect_filters(self):
        props = self.root / "Soviet/Props"
        props.mkdir(parents=True)
        (props / "mine.xml").write_text("""
            <AssetDeclaration><GameObject id="mine" KindOf="PROJECTILE SMALL_MISSILE">
                <Behaviors><FireWeaponWhenDead DeathWeapon="blast" InitiallyActive="true" /></Behaviors>
            </GameObject></AssetDeclaration>
        """)
        (self.data / "ObjectCreationLists.xml").write_text("""
            <AssetDeclaration><ObjectCreationList id="spawn">
                <CreateObject><CreateObject>mine</CreateObject></CreateObject>
            </ObjectCreationList></AssetDeclaration>
        """)
        weapon = self.load("""
            <WeaponTemplate id="launcher"><Nuggets>
                <WeaponOCLNugget WeaponOCL="spawn">
                    <SpecialObjectFilter Rule="ANY" Include="VEHICLE STRUCTURE" Exclude="INFANTRY">
                        <ExcludeThing>special</ExcludeThing>
                    </SpecialObjectFilter>
                </WeaponOCLNugget>
            </Nuggets></WeaponTemplate>
            <WeaponTemplate id="blast"><Nuggets>
                <DamageNugget Damage="200" DamageType="CANNON" ForbiddenTargetObjectStatus="SUBMERGED">
                    <SpecialObjectFilter Rule="ALL" StatusBitFlagsExclude="AIRBORNE_TARGET" />
                </DamageNugget>
            </Nuggets></WeaponTemplate>
        """)["launcher"]
        self.assertEqual(weapon["damage"][0]["value"], 200)
        first, second = weapon["filters"]
        self.assertEqual(weapon["damage"][0]["filter"], 1)
        self.assertEqual(second["parent"], 0)
        self.assertEqual(first["include"], ["VEHICLE", "STRUCTURE"])
        self.assertEqual(first["excludeThings"], ["special"])
        self.assertEqual(second["forbiddenStatus"], ["AIRBORNE_TARGET", "SUBMERGED"])

    def test_bad_references_do_not_silently_drop_damage(self):
        with self.assertRaisesRegex(ValueError, "Invalid weapon reference"):
            self.load('<WeaponTemplate id="bad" inheritFrom="missing"/>')
        with self.assertRaisesRegex(ValueError, "Cyclic warhead"):
            self.load('<WeaponTemplate id="bad"><Nuggets><ProjectileNugget WarheadTemplate="bad" />'
                      '</Nuggets></WeaponTemplate>')

    def test_scalar_filters_are_local_to_each_payload_not_launcher_requirements(self):
        weapons = self.load("""
            <WeaponTemplate id="launcher" RadiusDamageAffects="ENEMIES">
                <Nuggets><ProjectileNugget WarheadTemplate="burst" /></Nuggets>
            </WeaponTemplate>
            <WeaponTemplate id="burst" RadiusDamageAffects="ALLIES ENEMIES" DamageDealtAtSelfPosition="true">
                <Nuggets>
                    <DamageNugget Damage="99999" OnlyKillOwnerWhenTriggered="true" />
                    <DamageNugget Damage="100" Radius="20" DamageArc="5d" DamageTaperOff="25">
                        <DamageScalarDetails Scalar="28%">
                            <Filter Rule="NONE"><IncludeThing>miner</IncludeThing></Filter>
                        </DamageScalarDetails>
                        <DamageScalarDetails Scalar="50%"><Filter Rule="ALL" Relationship="ALLIES" /></DamageScalarDetails>
                    </DamageNugget>
                    <DamageNugget Damage="40" />
                </Nuggets>
            </WeaponTemplate>
        """)
        self.assertTrue(weapons["burst"]["killsOwner"])
        self.assertNotIn("killsOwner", weapons["launcher"])
        self.assertNotIn("filters", weapons["launcher"])
        first, second = weapons["launcher"]["damage"]
        self.assertEqual((first["value"], first["radius"], first["arcDegrees"], first["damageTaperOff"]),
                         (100, 20, 5, 25))
        self.assertTrue(first["atSelfPosition"])
        self.assertEqual(first["radiusAffects"], ["ALLIES", "ENEMIES"])
        miner, ally = first["targetScalars"]
        self.assertEqual((miner["multiplier"], miner["filter"]["includeThings"]), (0.28, ["miner"]))
        self.assertEqual((ally["multiplier"], ally["filter"]["relationship"]), (0.5, ["ALLIES"]))
        self.assertNotIn("targetScalars", second)

    def test_kind_of_references_resolve_before_inheritance(self):
        expand = import_module("import-weapons").expand_kind_of
        defines = {"BASE": "VEHICLE EGG", "ALIAS": "=$BASE", "CYCLE": "=$CYCLE"}
        self.assertEqual(expand("=$ALIAS+' FS_TECHNOLOGY'", defines), "VEHICLE EGG FS_TECHNOLOGY")
        self.assertEqual(expand("+SHIP -EGG", defines), "+SHIP -EGG")
        for invalid in ("=$MISSING", "=$CYCLE", "=$BASE+bad"):
            with self.assertRaisesRegex(ValueError, "Invalid KindOf"):
                expand(invalid, defines)


class WeaponCatalogTests(unittest.TestCase):
    def test_committed_snapshots_serialize_in_stable_order_and_resolve_bindings(self):
        manifest = load_manifest()
        contents = {name: catalog_path(manifest, name).read_text(encoding="utf-8")
                    for name in ("weapons", "modifiers", "loadouts")}
        data = {**json.loads(contents["loadouts"]), "modifiers": json.loads(contents["modifiers"]),
                "weapons": json.loads(contents["weapons"])}
        importer = import_module("import-weapons")
        self.assertEqual(importer.serialize(data), contents)
        self.assertEqual(set(data["unmapped"]), importer.UNMAPPED)
        for template, entry in data["loadouts"].items():
            for binding in entry["slots"] + entry.get("effects", []):
                self.assertIn(binding["weapon"], data["weapons"], template)

    def test_check_reports_missing_and_stale_files_without_writing(self):
        manifest = load_manifest()
        with TemporaryDirectory() as temp, patch("ra3_catalog.DATA_DIR", Path(temp)):
            (Path(temp) / "catalog").mkdir()
            write_catalog(manifest, {"modifiers": "old"})
            contents = {"modifiers": "new", "weapons": "new"}
            with self.assertRaisesRegex(SystemExit, r"modifiers\.json.*weapons\.json"):
                write_catalog(manifest, contents, check=True)
            self.assertEqual(catalog_path(manifest, "modifiers").read_text(), "old")
            self.assertFalse(catalog_path(manifest, "weapons").exists())
            manifest["catalog"]["weapons"] = "catalog/../manifest.json"
            with self.assertRaisesRegex(ValueError, "Invalid catalog path"):
                write_catalog(manifest, contents)
            self.assertEqual(catalog_path(manifest, "modifiers").read_text(), "old")

    def test_checkout_revision_must_match_but_an_archive_needs_no_git(self):
        with TemporaryDirectory() as temp:
            xml = Path(temp) / "Red Alert 3/Xml"
            xml.mkdir(parents=True)
            manifest = load_manifest(xml)
            (Path(temp) / ".git").mkdir()
            with patch("ra3_catalog.shutil.which", return_value="git"), \
                    patch("ra3_catalog.subprocess.check_output", return_value="0" * 40):
                with self.assertRaisesRegex(ValueError, "XML revision"):
                    load_manifest(xml)
            with patch("ra3_catalog.shutil.which", return_value=None):
                self.assertEqual(load_manifest(xml), manifest)

    def test_manifest_cannot_redirect_generated_assets_into_manual_catalogs(self):
        manifest = load_manifest()
        paths = manifest["catalog"]
        paths["weapons"], paths["units"] = paths["units"], paths["weapons"]
        with TemporaryDirectory() as temp, patch("ra3_catalog.DATA_DIR", Path(temp)):
            schema = "schemas/manifest.schema.json"
            (Path(temp) / "schemas").mkdir()
            (Path(temp) / schema).write_bytes((DATA_DIR / schema).read_bytes())
            (Path(temp) / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Catalog paths"):
                load_manifest()
