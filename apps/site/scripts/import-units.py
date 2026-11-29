"""Generate the site catalog from EA's published Red Alert 3 XML."""
import argparse
import csv
import json
import re
import xml.etree.ElementTree as ET
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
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
DAMAGE_TAGS = {
    "DamageNugget", "MetaImpactNugget", "DamageOverTimeNugget", "StealingDamageNugget",
}
WEAPON_MODULES = {"WeaponSetUpdate", "TurretAIUpdate", "IFVContainer"}
WEAPON_ATTRS = {"WeaponTemplate", "DeathWeapon", "DeathWeaponTemplate", "FireWeapon"}
UI_INVISIBLE_WEAPONS = re.compile(r"Dummy|ContactPoint|Docking|NoWeapon|CatalystInfantryDeathWeapon", re.I)
XAI = "{uri:ea.com:eala:asset:instance}"
SCIENCE = {"RequiredObject", "NeededUpgrade", "RequiredScience", "ForbiddenObject"}
DELAYED_WEAPONS = {
    "SovietAntiVehicleInfantryMagneticBomb": "SovietAntiVehicleInfantryMagneticBombExplosion",
}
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
                elements[identifier] = node
                locations[identifier] = relative.as_posix()
    return elements, locations


def build_catalog(source):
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
        node = assets.get(identifier)
        if node is None:
            return ()
        return (*ancestors(node.get("inheritFrom")), node)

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

    def timings(identifier):
        times = {}
        for tag, label in (("FiringDuration", "firing"), ("ClipReloadTime", "reload"),
                           ("PreAttackDelay", "windup"), ("DelayBetweenShots", "between")):
            minimum = number(one(identifier, tag, "MinSeconds"))
            maximum = number(one(identifier, tag, "MaxSeconds"))
            if minimum is not None or maximum is not None:
                times[label] = [minimum, maximum]
        return times

    @lru_cache(maxsize=None)
    def damage_parts(identifier, seen=()):
        if identifier in seen:
            return []
        nuggets = children(identifier, ".//Nuggets/*",
                           lambda node: node.get("id") or tuple(node.attrib.items()))
        parts = []
        for nugget in nuggets:
            if nugget.tag in DAMAGE_TAGS and (damage := number(nugget.get("Damage"))) is not None:
                parts.append({
                    "value": damage, "type": nugget.get("DamageType"),
                    "radius": number(nugget.get("Radius")), "source": identifier,
                    "mechanism": nugget.tag,
                })
            if warhead := nugget.get("WarheadTemplate"):
                parts.extend(damage_parts(warhead, (*seen, identifier)))
        return parts

    def weapons(identifiers):
        bindings = defaultdict(lambda: {"modes": set(), "slots": set(), "forms": set()})
        for identifier in identifiers:
            for node in reversed(ancestors(identifier)):
                for child in node.iter():
                    refs = []
                    if child.tag == "Weapon" and child.get("Template"):
                        refs.append(child.attrib["Template"])
                    if child.tag in WEAPON_MODULES or child.get("id", "").startswith("ModuleTag_"):
                        refs.extend(child.attrib[key] for key in sorted(WEAPON_ATTRS & child.attrib.keys()))
                    for ref in refs:
                        if ref in assets and assets[ref].tag == "WeaponTemplate" and not UI_INVISIBLE_WEAPONS.search(ref):
                            bindings[ref]["modes"].update(child.get("ObjectStatus", "").split())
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
            attack_range = number(attr(identifier, "AttackRange"))
            delayed = DELAYED_WEAPONS.get(identifier)
            if identifier.startswith("Leech_"):
                label = "缴获武器"
            if identifier.startswith("AAAVT1_") and identifier not in WEAPON_NAMES:
                label = "载员武器"
            result.append({
                "id": identifier,
                "label": label,
                "path": locations[identifier],
                "range": attack_range if attack_range is not None and attack_range < 10000 else None,
                "targets": (attr(identifier, "RequiredAntiMask") or "").split(),
                "modes": sorted(binding["modes"]),
                "forms": sorted(binding["forms"]),
                "clip": number(attr(identifier, "ClipSize")),
                "timings": timings(identifier),
                "damage": damage_parts(delayed or identifier),
                "delayed": delayed is not None,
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
        return {
            "id": identifier,
            "path": locations[identifier],
            "price": number(one(identifier, "ObjectResourceInfo/BuildCost", "Amount",
                                lambda node: "ORE" in node.get("Account", ""))),
            "buildSeconds": number(attr(identifier, "BuildTime")),
            "health": number(one(identifier, "Body/*", "MaxHealth")),
            "sight": number(one(identifier, "VisionInfo", "VisionRange")),
            "shroudRange": number(one(identifier, "VisionInfo", "ShroudClearingRange")),
            "requirements": [{"kind": node.tag, "id": node.text.strip()}
                             for node in dependencies if node.tag in SCIENCE and node.text],
            "speeds": [{"condition": node.get("Condition", "NORMAL"), "value": speed,
                        "locomotor": node.get("Locomotor", "")}
                       for node in speed_sets if (speed := number(node.get("Speed"))) is not None],
            "armors": [{
                "condition": node.get("Conditions", node.get("Condition", "NORMAL")),
                "id": node.attrib["Armor"], "default": number(attr(node.attrib["Armor"], "Default")),
                "damage": {row.get("Damage"): number(row.get("Percent"))
                           for row in children(node.attrib["Armor"], "Armor", lambda row: row.get("Damage"))
                           if row.get("Damage")},
            } for node in armor_sets if node.get("Armor") in assets],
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
    args = parser.parse_args()
    data = build_catalog(args.xml_root)
    output = ROOT / "src/data/units.json"
    output.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(data['units'])} unit entries to {output}")


if __name__ == "__main__":
    main()
