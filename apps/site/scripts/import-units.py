"""Generate the shared unit profiles and site descriptions from EA's Red Alert 3 XML."""
import argparse
import csv
import json
import re
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from functools import lru_cache
from itertools import groupby
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parents[1] / "scripts"))
from ra3_weapons import load_weapons

SOURCE_REVISION = "3aad8e412961ab543192ae70f8503dc8e178e095"
FACTIONS = {
    "Allied": ("allies", ("Barracks", "WarFactory", "NavalYard", "Airfield")),
    "Soviet": ("soviets", ("Barracks", "WarFactory", "NavalYard", "Airfield")),
    "Japan": ("empire", ("Barracks", "WarFactory", "NavalYard", "ConstructionYard")),
}
EXPECTED_PRODUCTION_COUNTS = {"allies": 21, "soviets": 21, "empire": 29}
ALIASES = {"AlliedAntiInfantryVehicle_Ground": "AlliedAntiInfantryVehicle",
           "SovietAntiAirShip_Ground": "SovietAntiAirShip"}
EXTRA_FORMS = {"JapanAntiVehicleInfantry": ("JapanAntiVehicleInfantry_Ambush",),
               "SovietBomberAircraft": ("SovietBomberAircraft_Special",)}
SPECIAL_CATALOG_SECTIONS = {"campaign", "spawned"}
WEAPON_MODULES = {"WeaponSetUpdate", "TurretAIUpdate", "IFVContainer"}
WEAPON_ATTRS = {"WeaponTemplate", "DeathWeapon", "DeathWeaponTemplate", "FireWeapon", "SpecialWeapon", "SweepWeapon"}
UI_INVISIBLE_WEAPONS = re.compile(r"Dummy|ContactPoint|Docking|NoWeapon|CatalystInfantryDeathWeapon", re.I)
XAI = "{uri:ea.com:eala:asset:instance}"
SCIENCE = {"RequiredObject", "NeededUpgrade", "RequiredScience", "ForbiddenObject"}
WEAPON_NAMES = {
    "AlliedAntiVehicleVehicleTech1Cannon": "主炮",
    "AlliedAntiVehicleVehicleTech1TargetPainter": "目标指示器",
    "AlliedAntiStructureAttackDrones": "释放舰载无人机",
    "AlliedAttackDroneMissle": "舰载导弹",
    "JapanAntiInfantryVehicleGun": "机甲机枪",
    "JapanFighterAircraftGun": "战机机炮",
    "JapanAntiAirShipWeapon": "海翼防空导弹",
    "JapanAntiAirShipGun": "天翼对地机炮",
    "JapanAntiAirVehicleTech1_LandMissileLauncher": "打击者 VX 防空导弹",
    "JapanAntiAirVehicleTech1_AirMissileLauncher": "直升机 VX 对地导弹",
    "SovietAntiVehicleVehicleTech1CannonWeapon": "主炮",
    "SovietAntiVehicleVehicleTech1LeechBeamWeapon": "吸血光束",
    "SovietAntiVehicleInfantryMagneticBomb": "磁性地雷",
    "SovietAntiVehicleFlakLauncher": "对地高射炮",
    "SovietAntiVehicleFlakLauncher_Aircraft": "对空高射炮",
    "AlliedAntiAirVehicleTech1MissileGroundLauncher": "对地导弹",
    "AlliedAntiAirVehicleTech1MissileLauncher": "对空导弹",
    "AAAVT1_RepairWeapon": "维修装置",
    "JapanAntiAirShipWeapon_JapanAdvancedMissilePacks": "海翼防空导弹（升级）",
    "JapanNavalScoutShipKamikazeMeleeAttack": "自爆突袭（发起）",
    "JapanNavalScoutShipKamikazeAttackWarhead": "自爆突袭（引爆）",
    "SovietAntiNavyShipTech2SuperTorpedos": "超级鱼雷",
    "JapanAntiVehicleShipTorpedoSpread": "扇形鱼雷",
    "SovietAntiNavyShipTech1TeslaNovaImpact": "电弧扩散",
    "AlliedAntiNavalScoutSonarSweepWeapon": "声呐冲击",
}


def number(value):
    if value and re.fullmatch(r"[+-]?\d+(?:\.\d+)?(?:s|ms)?", value):
        if value.endswith("ms"):
            return float(value[:-2]) / 1000
        value = float(value.removesuffix("s"))
        return int(value) if value.is_integer() else value
    return None


@lru_cache(maxsize=None)
def xml(path):
    root = ET.parse(path).getroot()
    for element in root.iter():
        element.tag = element.tag.split("}")[-1]
    return root


def read_assets(source, paths, tags):
    elements, locations = {}, {}
    for relative in sorted(set(paths)):
        for node in xml(source / relative):
            identifier = node.get("id")
            if node.tag in tags and identifier:
                if identifier in elements:
                    raise ValueError(f"Duplicate asset {identifier} in {locations[identifier]} and {relative}")
                elements[identifier] = node
                locations[identifier] = relative.as_posix()
    return elements, locations


def damage_summary(weapon):
    """Only coalesce identical consecutive payloads. Keep alternate effects and filters separate."""
    for part, repeats in groupby(weapon["damage"]):
        yield {
            **part, "count": sum(1 for _ in repeats),
            "unit": part.get("unit"), "estimate": part.get("estimate", False),
            "requiredUpgrade": part.get("requiredUpgrade"), "forbiddenUpgrade": part.get("forbiddenUpgrade"),
            "radius": part.get("radius"), "arcDegrees": part.get("arcDegrees"),
            "damageTaperOff": part.get("damageTaperOff"), "atSelfPosition": part.get("atSelfPosition", False),
            "interval": part.get("interval"), "duration": part.get("duration"), "delay": part.get("delay"),
        }


def build_catalog(source):
    resolved_weapons = load_weapons(source)
    defines = {d.attrib["name"]: d.attrib["value"]
               for d in xml(source / "GlobalData/GlobalDefines.xml").findall("Defines/Define")}

    def stat(value):
        seen = set()
        while value and value.startswith("=$"):
            key = value[2:]
            if key in seen or key not in defines:
                raise ValueError(f"Invalid unit stat reference: {value}")
            seen.add(key)
            value = defines[key]
        parsed = number(value.removesuffix("%")) if value else None
        if parsed is None:
            raise ValueError(f"Missing or unsupported unit stat: {value!r}")
        return parsed

    def optional_stat(value):
        return stat(value) if value is not None else None

    files = [path.relative_to(source) for folder in FACTIONS for directory in
             ("Units", "Eggs", "Units_Campaign", "Units_SinglePlayerCampaign")
             for path in (source / folder / directory).glob("*.xml")]
    files += [path.relative_to(source) for path in (source / "BaseObjects").glob("*.xml")]
    files += [Path("GlobalData") / filename for filename in (
        "Armor.xml", "Weapon.xml", "SpecialPowerTemplates.xml",
        "LogicCommand.xml", "LogicCommandSet.xml", "Locomotor.xml",
    )]
    tags = {"GameObject", "ArmorTemplate", "WeaponTemplate", "SpecialPowerTemplate",
            "LogicCommand", "LogicCommandSet", "LocomotorTemplate"}
    assets, locations = read_assets(source, files, tags)

    @lru_cache(maxsize=None)
    def ancestors(identifier):
        # Command sets may be absent. Once an asset exists, its entire base chain is required.
        node = assets.get(identifier)
        chain, seen = [], set()
        while node is not None:
            key = node.attrib["id"]
            if key in seen:
                raise ValueError(f"Cyclic inheritance for {identifier}: {key}")
            seen.add(key)
            chain.append(node)
            if not (parent := node.get("inheritFrom")):
                break
            if parent not in assets or assets[parent].tag != node.tag:
                raise ValueError(f"Unknown {node.tag} parent {parent} for {key}")
            node = assets[parent]
        return tuple(reversed(chain))

    def attr(identifier, name):
        return next((node.attrib[name] for node in reversed(ancestors(identifier))
                     if name in node.attrib), None)

    def children(identifier, selector, key):
        selected = {}
        for node in ancestors(identifier):
            for child in node.findall(selector):
                token = key(child)
                if child.get(XAI + "joinAction") == "Remove":
                    selected.pop(token, None)
                else:
                    selected[token] = child
        return list(selected.values())

    def one(identifier, selector, attribute, predicate=lambda _: True):
        for node in reversed(ancestors(identifier)):
            result = next((child.get(attribute) for child in node.findall(selector)
                           if predicate(child) and attribute in child.attrib), None)
            if result is not None:
                return result
        return None

    def command_set(identifier):
        return dict.fromkeys(cmd.text.strip() for node in ancestors(identifier)
                             for cmd in node.findall("Cmd") if cmd.text)

    def canonical(identifier):
        return ALIASES.get(identifier, identifier.removesuffix("_Naval"))

    producers = defaultdict(list)
    for faction, (_, production_buildings) in FACTIONS.items():
        for building in production_buildings:
            for command in command_set(f"{faction}{building}CommandSet"):
                unit = assets[command].findtext("Object")
                if unit and (building != "ConstructionYard" or unit.endswith("Egg")):
                    producers[canonical(unit)].append((unit, building))

    def weapons(identifiers):
        bindings = defaultdict(lambda: {"modes": set(), "upgrades": set(), "slots": set(), "forms": set()})
        for identifier in identifiers:
            for node in reversed(ancestors(identifier)):
                for child in node.iter():
                    refs = []
                    if child.tag == "Weapon" and child.get("Template"):
                        refs.append(child.attrib["Template"])
                    if child.tag in WEAPON_MODULES or child.get("id", "").startswith("ModuleTag_"):
                        refs.extend(child.attrib[key] for key in sorted(WEAPON_ATTRS & child.attrib.keys()))
                    for ref in refs:
                        if ref not in resolved_weapons or UI_INVISIBLE_WEAPONS.search(ref):
                            continue
                        # Skip pure animation/trigger weapons already described by the ability.
                        stats = resolved_weapons[ref]
                        if child.get("SpecialWeapon") == ref and not stats["damage"] and not 0 < stats["range"] < 10000:
                            continue
                        bindings[ref]["modes"].update(child.get("ObjectStatus", "").split())
                        if upgrade := child.get("Upgrade"):
                            bindings[ref]["upgrades"].add(upgrade)
                        bindings[ref]["slots"].add(child.get("Ordering", "ABILITY"))
                        bindings[ref]["forms"].add(identifier)
        result = []
        for index, (identifier, binding) in enumerate(bindings.items(), start=1):
            if identifier in WEAPON_NAMES:
                label = WEAPON_NAMES[identifier]
            elif "SECONDARY_WEAPON" in binding["slots"] and "PRIMARY_WEAPON" not in binding["slots"]:
                label = "副武器"
            elif "ABILITY" in binding["slots"]:
                label = "技能武器"
            else:
                label = "主武器" if index == 1 else "武器变体"
            stats = resolved_weapons[identifier]
            attack_range = stats["range"]
            if identifier.startswith("Leech_"):
                label = "缴获武器"
            if identifier.startswith("AAAVT1_") and identifier not in WEAPON_NAMES:
                label = "载员武器"
            if identifier.endswith("ForBridges"):
                label += "（桥梁）"
            result.append({
                "id": identifier,
                "label": label,
                "path": locations[identifier],
                "range": attack_range if 0 < attack_range < 10000 else None,
                "minRange": stats["minRange"],
                "targets": stats["targets"],
                "modes": sorted(binding["modes"].union(stats.get("requiredStatus", []))),
                "upgrades": sorted(binding["upgrades"]),
                "forms": sorted(binding["forms"]),
                "clip": stats["clip"],
                "timings": stats["timings"],
                "filters": stats.get("filters", []),
                "damage": list(damage_summary(stats)),
                "killsOwner": stats.get("killsOwner", False),
                "delayed": identifier == "SovietAntiVehicleInfantryMagneticBomb",
            })
        return result

    def movement(node):
        loc = node.attrib["Locomotor"]
        if loc not in assets or assets[loc].tag != "LocomotorTemplate":
            raise ValueError(f"Unknown locomotor {loc}")
        return {
            "condition": node.get("Condition", "NORMAL"), "value": stat(node.get("Speed")),
            "locomotor": loc, "surfaces": (attr(loc, "Surfaces") or "").split(),
            "turnSeconds": stat(attr(loc, "TurnTimeSeconds") or "1s"),
            "damagedTurnSeconds": stat(attr(loc, "TurnTimeDamagedSeconds") or "0s"),
            "accelerationSeconds": stat(attr(loc, "AccelerationSeconds") or "1s"),
            "brakingSeconds": stat(attr(loc, "BrakingSeconds") or "1s"),
            "damagedSpeedPercent": stat(attr(loc, "MaxSpeedDamaged") or "100%"),
            "canReverse": attr(loc, "CanReverseMove") == "true",
        }

    def levels(fields):
        # Schema defaults in AssetTypeGameObject.xsd. Zero is a valid explicit level.
        return {"crusherLevel": int(fields.get("CrusherLevel", "0")),
                "crushableLevel": int(fields.get("CrushableLevel", "127"))}

    def crusher(identifier):
        fields, rules = {}, []
        for obj in ancestors(identifier):
            for info in obj.findall("CrusherInfo"):
                if info.get(XAI + "joinAction") in {"Replace", "Remove"}:
                    fields.clear()
                    rules.clear()
                if info.get(XAI + "joinAction") == "Remove":
                    continue
                fields.update(info.attrib)
                # Preserve declaration order (e.g. Tankbuster ATTACKING precedes USER_6).
                for rule in info.findall("ExtraCrushLevels"):
                    rules.append({"source": obj.attrib["id"], "condition": rule.attrib["ModelConditionMatch"],
                                  **levels(rule.attrib)})
        if not fields:
            raise ValueError(f"Missing CrusherInfo for {identifier}")
        return {
            **levels(fields), "conditions": rules,
            "decelerationPercent": stat(fields.get("CrushDecelerationPercent", "0")),
            "minVelocityPercent": stat(fields.get("MinCrushVelocityPercent", "1")),
            "equalLevelProps": fields.get("CrushEqualLevelProps") == "true",
            "weapon": fields.get("CrushWeapon"),
        }

    def geometry(identifier):
        result = []
        for obj in ancestors(identifier):
            for geo in obj.findall("Geometry"):
                if geo.get(XAI + "joinAction") in {"Replace", "Remove"}:
                    result.clear()
                if geo.get(XAI + "joinAction") == "Remove":
                    continue
                for shape in geo.findall("Shape"):
                    offset = shape.find("Offset")
                    result.append({
                        "type": shape.attrib["Type"], "majorRadius": stat(shape.get("MajorRadius")),
                        "minorRadius": optional_stat(shape.get("MinorRadius")), "height": stat(shape.get("Height")),
                        "offset": {k: stat(offset.get(k, "0")) if offset is not None else 0 for k in "xyz"},
                    })
        return result

    def form(identifier):
        dependencies = []
        for node in ancestors(identifier):
            for dependency in node.findall("GameDependency"):
                action = dependency.get(XAI + "joinAction")
                if action in {"Remove", "Replace"}:
                    dependencies.clear()
                if action != "Remove":
                    dependencies.extend(dependency)
        speed_sets = children(identifier, "LocomotorSet",
                              lambda node: node.get("id") or node.get("Locomotor"))
        armor_sets = children(identifier, "ArmorSet",
                              lambda node: node.get("Conditions", node.get("Condition", "NORMAL")))
        for node in armor_sets:
            name = node.get("Armor")
            if name not in assets or assets[name].tag != "ArmorTemplate":
                raise ValueError(f"Unknown ArmorTemplate {name} for {identifier}")
        if not armor_sets:
            raise ValueError(f"Missing ArmorSet for {identifier}")
        if not speed_sets:
            raise ValueError(f"Missing LocomotorSet for {identifier}")
        return {
            "id": identifier,
            "path": locations[identifier],
            "price": optional_stat(one(identifier, "ObjectResourceInfo/BuildCost", "Amount",
                                       lambda node: "ORE" in node.get("Account", ""))),
            "buildSeconds": optional_stat(attr(identifier, "BuildTime")),
            "health": stat(one(identifier, "Body/*", "MaxHealth")),
            "sight": stat(one(identifier, "VisionInfo", "VisionRange")),
            "shroudRange": stat(one(identifier, "VisionInfo", "ShroudClearingRange")),
            "detectionRange": optional_stat(one(identifier, "Behaviors/StealthDetectorUpdate", "DetectionRange")),
            "transportCapacity": optional_stat(one(identifier, "Behaviors/TransportContain", "ContainMax")),
            "crusher": crusher(identifier),
            "geometry": geometry(identifier),
            "requirements": [{"kind": node.tag, "id": node.text.strip()}
                             for node in dependencies if node.tag in SCIENCE and node.text],
            "speeds": [movement(node) for node in speed_sets],
            "armors": [{
                "condition": node.get("Conditions", node.get("Condition", "NORMAL")),
                "id": node.attrib["Armor"], "default": stat(attr(node.attrib["Armor"], "Default") or "100"),
                "side": stat(attr(node.attrib["Armor"], "SideDamageScalar") or "100"),
                "rear": stat(attr(node.attrib["Armor"], "RearDamageScalar") or "100"),
                "scalar": stat(attr(node.attrib["Armor"], "DamageScalar") or "100"),
                "damage": {row.get("Damage"): stat(row.get("Percent"))
                           for row in children(node.attrib["Armor"], "Armor", lambda row: row.get("Damage"))
                           if row.get("Damage")},
            } for node in armor_sets],
        }

    def ability_for(unit):
        result = []
        seen = set()
        for command in command_set(attr(unit, "CommandSet")):
            power = assets[command].findtext("SpecialPower")
            if power and power not in seen:
                seen.add(power)
                result.append({"id": power, "path": locations.get(power),
                               "reload": number(attr(power, "ReloadTime")),
                               "target": attr(power, "TargetType")})
        return result

    with (ROOT / "src/data/unit-notes.tsv").open(encoding="utf-8", newline="") as notes:
        rows = list(csv.DictReader(notes, delimiter="\t"))
    regular = {row["template"] for row in rows if row["category"] not in SPECIAL_CATALOG_SECTIONS}
    if regular != producers.keys():
        raise ValueError(f"Roster mismatches. Missing notes: {producers.keys() - regular}. "
                         f"Extra notes: {regular - producers.keys()}.")
    if len({row["slug"] for row in rows}) != len(rows):
        raise ValueError("Duplicate unit slug.")

    units = []
    counts = defaultdict(int)
    for row in rows:
        identifier = row["template"]
        faction = next(code for prefix, (code, _) in FACTIONS.items() if identifier.startswith(prefix))
        production = producers.get(identifier, ())
        identifiers = list(dict.fromkeys((identifier, *(unit for unit, _ in production),
                                          *EXTRA_FORMS.get(identifier, ()))))
        if missing := set(identifiers) - assets.keys():
            raise ValueError(f"Missing templates: {missing}")
        forms = [form(unit) for unit in identifiers]
        if production:
            counts[faction] += 1
            for unit in (form for form in forms if form["id"] in dict(production)):
                if any(unit[field] is None for field in ("price", "buildSeconds", "health")):
                    raise ValueError(f"Missing essential production stat for {unit['id']}")
        units.append({
            **row, "faction": faction,
            "production": [{"form": unit, "building": building} for unit, building in production],
            "forms": forms, "weapons": weapons(identifiers), "powers": ability_for(identifier),
        })
    if dict(counts) != EXPECTED_PRODUCTION_COUNTS:
        raise ValueError(f"Unexpected production counts {dict(counts)}.")
    return {"sourceRevision": SOURCE_REVISION, "productionCounts": dict(counts), "units": units}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xml_root", type=Path, help="Path to Red Alert 3/Xml in EA's archive")
    parser.add_argument("--check", action="store_true", help="Check the committed catalog without writing")
    args = parser.parse_args()
    data = build_catalog(args.xml_root)
    output = ROOT.parents[1] / "game-data/catalog/unit-catalog.json"
    content = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if output.read_text(encoding="utf-8") != content:
            raise SystemExit(f"{output} is stale")
    else:
        output.write_text(content, encoding="utf-8", newline="\n")
    print(f"{len(data['units'])} units, {sum(len(u['forms']) for u in data['units'])} forms in {output}")


if __name__ == "__main__":
    main()
