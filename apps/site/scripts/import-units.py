"""Generate the shared unit profiles and armor templates from EA's Red Alert 3 XML."""
import argparse
import json
import re
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from ra3_catalog import catalog_path, load_manifest, write_catalog
from ra3_weapons import load_weapons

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


def build_catalog(source, roster):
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
        bindings = defaultdict(lambda: {"modes": set(), "upgrades": set(), "forms": set()})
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
                        bindings[ref]["forms"].add(identifier)
        return [{
            "id": weapon,
            "path": locations[weapon],
            "modes": sorted(binding["modes"].union(resolved_weapons[weapon].get("requiredStatus", []))),
            "upgrades": sorted(binding["upgrades"]),
            "forms": sorted(binding["forms"]),
            "delayed": weapon == "SovietAntiVehicleInfantryMagneticBomb",
        } for weapon, binding in bindings.items()]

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

    armors = {}

    def armor_binding(node, identifier):
        name = node.get("Armor")
        if name not in assets or assets[name].tag != "ArmorTemplate":
            raise ValueError(f"Unknown ArmorTemplate {name} for {identifier}")
        if name not in armors:
            armors[name] = {
                "default": stat(attr(name, "Default") or "100"),
                "side": stat(attr(name, "SideDamageScalar") or "100"),
                "rear": stat(attr(name, "RearDamageScalar") or "100"),
                "scalar": stat(attr(name, "DamageScalar") or "100"),
                "damage": {row.get("Damage"): stat(row.get("Percent"))
                           for row in children(name, "Armor", lambda row: row.get("Damage"))
                           if row.get("Damage")},
            }
        return {"condition": node.get("Conditions", node.get("Condition", "NORMAL")), "id": name}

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
            "armors": [armor_binding(node, identifier) for node in armor_sets],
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

    regular = {row["template"] for row in roster if row["category"] not in SPECIAL_CATALOG_SECTIONS}
    if regular != producers.keys():
        raise ValueError(f"Roster mismatches. Missing: {producers.keys() - regular}. "
                         f"Extra: {regular - producers.keys()}.")
    for key in ("template", "slug"):
        if len({row[key] for row in roster}) != len(roster):
            raise ValueError(f"Duplicate unit {key}.")

    units = []
    counts = defaultdict(int)
    for row in roster:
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
            "template": identifier, "faction": faction,
            "production": [{"form": unit, "building": building} for unit, building in production],
            "forms": forms, "weapons": weapons(identifiers), "powers": ability_for(identifier),
        })
    if dict(counts) != EXPECTED_PRODUCTION_COUNTS:
        raise ValueError(f"Unexpected production counts {dict(counts)}.")
    return {"productionCounts": dict(counts), "units": units}, dict(sorted(armors.items()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xml_root", type=Path, help="Path to Red Alert 3/Xml in EA's archive")
    parser.add_argument("--check", action="store_true", help="Check the committed catalog without writing")
    args = parser.parse_args()
    manifest = load_manifest(args.xml_root)
    roster = json.loads(catalog_path(manifest, "roster").read_bytes())
    profiles, armors = build_catalog(args.xml_root, roster)
    write_catalog(manifest, {
        "unitProfiles": json.dumps(profiles, ensure_ascii=False, indent=2) + "\n",
        "armors": json.dumps(armors, ensure_ascii=False, indent=2) + "\n",
    }, check=args.check)
    forms = sum(len(u["forms"]) for u in profiles["units"])
    print(f"{len(profiles['units'])} units, {forms} forms, {len(armors)} armor templates")


if __name__ == "__main__":
    main()
