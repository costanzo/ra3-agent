"""Run with python -B -m unittest discover -s scripts -p test_ra3_units.py."""

from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


script = Path(__file__).resolve().parents[1] / "apps/site/scripts/import-units.py"
spec = spec_from_file_location("import_units", script)
units = module_from_spec(spec)
spec.loader.exec_module(units)


class UnitCatalogTests(unittest.TestCase):
    """Exercise a complete one-unit production catalog without an installed Mod SDK."""

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(units.xml.cache_clear)
        self.root = Path(tmp.name)
        notes = self.root / "src/data/unit-notes.tsv"
        notes.parent.mkdir(parents=True)
        notes.write_text("template\tslug\tcategory\nAlliedProbe\tprobe\tvehicle\n", encoding="utf-8")
        self.write("GlobalData/GlobalDefines", """
            <Defines>
                <Define name="SCOUT" value="=$CLEAR"/>
                <Define name="CLEAR" value="750"/>
                <Define name="WIDTH" value="6.5"/>
            </Defines>""")
        self.write("GlobalData/LogicCommand", '<LogicCommand id="Build"><Object>AlliedProbe</Object></LogicCommand>')
        self.write("GlobalData/LogicCommandSet", """
            <LogicCommandSet id="AlliedBarracksCommandSet"><Cmd>Build</Cmd></LogicCommandSet>""")
        self.write("GlobalData/Weapon", "")
        self.write("GlobalData/SpecialPowerTemplates", "")
        self.write("GlobalData/Armor", """
            <ArmorTemplate id="BaseArmor" SideDamageScalar="105" RearDamageScalar="110">
                <Armor Damage="EXPLOSIVE" Percent="100"/>
                <Armor Damage="GUN" Percent="50"/>
            </ArmorTemplate>
            <ArmorTemplate id="Hull" inheritFrom="BaseArmor">
                <Armor Damage="EXPLOSIVE" Percent="250"/>
            </ArmorTemplate>
            <ArmorTemplate id="Frozen" Default="0"/>""")
        self.write("GlobalData/Locomotor", """
            <LocomotorTemplate id="Land" Surfaces="GROUND" TurnTimeSeconds="250ms" CanReverseMove="true"/>
            <LocomotorTemplate id="Sea" inheritFrom="Land" Surfaces="WATER DEEP_WATER" MaxSpeedDamaged="75%"/>""")
        self.write("BaseObjects/BaseProbe", """
            <GameObject id="BaseProbe" BuildTime="4">
                <ObjectResourceInfo><BuildCost Account="ORE" Amount="250"/></ObjectResourceInfo>
                <Body><ActiveBody MaxHealth="200"/></Body>
                <VisionInfo VisionRange="175" ShroudClearingRange="=$SCOUT"/>
                <LocomotorSet Locomotor="Land" Condition="NORMAL" Speed="100"/>
                <LocomotorSet Locomotor="Sea" Condition="NORMAL" Speed="75"/>
                <ArmorSet Armor="BaseArmor"/>
                <ArmorSet Armor="Frozen" Conditions="SECONDARY_DAMAGE"/>
                <CrusherInfo CrusherLevel="20" CrushableLevel="20">
                    <ExtraCrushLevels ModelConditionMatch="SHRINK_EFFECT" CrushableLevel="1"/>
                </CrusherInfo>
                <Geometry><Shape Type="CYLINDER" MajorRadius="10" Height="18"/></Geometry>
            </GameObject>""")

    def write(self, name, declarations):
        path = self.root / (name + ".xml")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('<AssetDeclaration xmlns="uri:ea.com:eala:asset" xmlns:xai="uri:ea.com:eala:asset:instance">'
                        + declarations + '</AssetDeclaration>', encoding="utf-8")

    def catalog_unit(self, overrides=""):
        self.write("Allied/Units/Probe", '<GameObject id="AlliedProbe" inheritFrom="BaseProbe">'
                   + overrides + '</GameObject>')
        units.xml.cache_clear()
        with patch.multiple(units, ROOT=self.root, EXPECTED_PRODUCTION_COUNTS={"allies": 1}):
            return units.build_catalog(self.root)["units"][0]

    def load(self, overrides=""):
        return self.catalog_unit(overrides)["forms"][0]

    def test_weapon_summary_preserves_projectile_multiplicity_and_replacement(self):
        self.write("GlobalData/Weapon", """
            <WeaponTemplate id="BaseGun" AttackRange="150" MinimumAttackRange="30">
                <FiringDuration MinSeconds=".25s" MaxSeconds="500ms"/>
                <Nuggets><DamageNugget DamageType="CANNON" Damage="125"/></Nuggets>
            </WeaponTemplate>
            <WeaponTemplate id="NewGun" inheritFrom="BaseGun">
                <Nuggets xai:joinAction="Replace">
                    <ProjectileNugget WarheadTemplate="Burst"/>
                    <ProjectileNugget WarheadTemplate="Burst"/>
                </Nuggets>
            </WeaponTemplate>
            <WeaponTemplate id="Burst">
                <Nuggets><DamageNugget DamageType="EXPLOSIVE" Damage="100" Radius="25"/></Nuggets>
            </WeaponTemplate>""")
        gun, = self.catalog_unit('<Weapon Template="NewGun" Upgrade="heroic"/>')["weapons"]
        self.assertEqual((gun["range"], gun["minRange"], gun["upgrades"]), (150, 30, ["heroic"]))
        self.assertEqual(gun["timings"]["firing"], [0.25, 0.5])
        damage, = gun["damage"]
        self.assertEqual((damage["value"], damage["type"], damage["count"]), (100, "EXPLOSIVE", 2))

    def test_ability_conditions_units_and_owner_effects_survive_site_projection(self):
        self.write("GlobalData/Weapon", """
            <WeaponTemplate id="Power">
                <Nuggets>
                    <DamageNugget Damage="99999" OnlyKillOwnerWhenTriggered="true"/>
                    <SecondaryDamageNugget Amount="75"><ForbiddenUpgrade>tech</ForbiddenUpgrade></SecondaryDamageNugget>
                    <SecondaryDamageNugget Amount="75"><RequiredUpgrade>tech</RequiredUpgrade></SecondaryDamageNugget>
                    <StripMaxHealthPercentNugget AmountToStrip="4%"/>
                </Nuggets>
            </WeaponTemplate>""")
        power, = self.catalog_unit('<WeaponFireSpecialAbilityUpdate id="ModuleTag_Test" SpecialWeapon="Power"/>')["weapons"]
        self.assertTrue(power["killsOwner"])
        before, after, percent = power["damage"]
        self.assertEqual((before["forbiddenUpgrade"], after["requiredUpgrade"]), ("tech", "tech"))
        self.assertEqual((before["unit"], after["count"]), ("secondary", 1))
        self.assertEqual((percent["unit"], percent["value"]), ("percentMaxHealth", 4))

    def test_armor_binding_inherits_damage_and_preserves_other_states(self):
        form = self.load('<ArmorSet Armor="Hull"/>')
        normal, frozen = form["armors"]
        self.assertEqual((normal["condition"], normal["id"]), ("NORMAL", "Hull"))
        self.assertEqual((normal["side"], normal["rear"], normal["default"]), (105, 110, 100))
        self.assertEqual(normal["damage"], {"EXPLOSIVE": 250, "GUN": 50})
        self.assertEqual((frozen["condition"], frozen["default"]), ("SECONDARY_DAMAGE", 0))

    def test_unknown_assets_cannot_silently_become_default_armor_or_speed(self):
        for name in ("missing", "Land"):
            with self.assertRaisesRegex(ValueError, f"Unknown ArmorTemplate {name}"):
                self.load(f'<ArmorSet Armor="{name}"/>')
        with self.assertRaisesRegex(ValueError, "Unknown locomotor"):
            self.load('<LocomotorSet Locomotor="Hull" Speed="50"/>')
        for parent, error in (("absent", "Unknown ArmorTemplate parent"), ("BaseArmor", "Cyclic inheritance")):
            self.write("GlobalData/Armor", f'<ArmorTemplate id="BaseArmor" inheritFrom="{parent}"/>'
                       '<ArmorTemplate id="Frozen"/>')
            with self.assertRaisesRegex(ValueError, error):
                self.load()

    def test_crush_priority_and_replacement_respect_explicit_zero_and_defaults(self):
        form = self.load("""
            <CrusherInfo CrusherLevel="0">
                <ExtraCrushLevels ModelConditionMatch="ATTACKING" CrushableLevel="10"/>
                <ExtraCrushLevels ModelConditionMatch="USER_6" CrushableLevel="30"/>
            </CrusherInfo>""")
        crush = form["crusher"]
        self.assertEqual((crush["crusherLevel"], crush["crushableLevel"]), (0, 20))
        self.assertEqual([(r["condition"], r["crushableLevel"]) for r in crush["conditions"]],
                         [("SHRINK_EFFECT", 1), ("ATTACKING", 10), ("USER_6", 30)])
        replaced = self.load('<CrusherInfo xai:joinAction="Replace" CrusherLevel="1"/>')["crusher"]
        self.assertEqual((replaced["crusherLevel"], replaced["crushableLevel"], replaced["conditions"]), (1, 127, []))

    def test_geometry_replacement_offsets_and_shroud_macros(self):
        form = self.load("""
            <Geometry xai:joinAction="Replace">
                <Shape Type="BOX" MajorRadius="22" MinorRadius="=$WIDTH" Height="13"><Offset x="-20" z="6"/></Shape>
                <Shape Type="CYLINDER" MajorRadius="5" Height="12"/>
            </Geometry>""")
        first, second = form["geometry"]
        self.assertEqual(first["offset"], {"x": -20, "y": 0, "z": 6})
        self.assertEqual(first["minorRadius"], 6.5)
        self.assertIsNone(second["minorRadius"])
        self.assertEqual((form["sight"], form["shroudRange"]), (175, 750))
        for value in ("=$MISSING", "=$SCOUT"):
            self.write("GlobalData/GlobalDefines", f'<Defines><Define name="SCOUT" value="{value}"/></Defines>')
            with self.assertRaisesRegex(ValueError, "Invalid unit stat reference"):
                self.load()

    def test_land_and_water_share_a_condition_without_collapsing_distinct_movement_profiles(self):
        land, sea = self.load()["speeds"]
        self.assertEqual((land["condition"], sea["condition"]), ("NORMAL", "NORMAL"))
        self.assertEqual((land["value"], sea["value"]), (100, 75))
        self.assertEqual(land["surfaces"], ["GROUND"])
        self.assertEqual(sea["surfaces"], ["WATER", "DEEP_WATER"])
        self.assertEqual((land["damagedSpeedPercent"], sea["damagedSpeedPercent"]), (100, 75))
        self.assertTrue(sea["canReverse"])
        self.assertEqual((sea["turnSeconds"], sea["accelerationSeconds"]), (0.25, 1))


class CommittedWeaponTests(unittest.TestCase):
    def test_every_displayed_payload_matches_the_same_sdk_weapon(self):
        catalog = script.parents[3] / "game-data/catalog"
        site = json.loads((catalog / "unit-catalog.json").read_bytes())
        sdk = json.loads((catalog / "weapon-catalog.json").read_bytes())
        self.assertEqual(site["sourceRevision"], sdk["sourceRevision"])
        for unit in site["units"]:
            for weapon in unit["weapons"]:
                with self.subTest(template=unit["template"], weapon=weapon["id"]):
                    source = sdk["weapons"][weapon["id"]]
                    for field in ("minRange", "clip", "timings", "targets"):
                        self.assertEqual(weapon[field], source[field])
                    self.assertEqual(weapon["filters"], source.get("filters", []))
                    self.assertEqual(weapon["killsOwner"], source.get("killsOwner", False))
                    parts = [part for part in weapon["damage"] for _ in range(part["count"])]
                    self.assertEqual(len(parts), len(source["damage"]))
                    for expected, actual in zip(source["damage"], parts):
                        self.assertEqual({key: actual[key] for key in expected}, expected)
