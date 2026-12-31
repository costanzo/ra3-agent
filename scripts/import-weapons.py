"""Build the SDK's offline weapon catalog from the base Red Alert 3 Mod SDK."""
import argparse
import json
import re
from pathlib import Path

from ra3_weapons import JOIN, _read, load_weapons

CATALOG_DIR = Path(__file__).resolve().parents[1] / "game-data/catalog"
REVISION = "3aad8e412961ab543192ae70f8503dc8e178e095"
FACTIONS = ("Allied", "Soviet", "Japan")
DIRECTORIES = ("Units", "Eggs", "Structures", "Units_Campaign", "Units_SinglePlayerCampaign")
# Neither label names a GameObject in this revision. Never guess a weapon by display name.
UNMAPPED = {"AlliedSciencelab", "NeutralGarrisonableStructure"}
EFFECTS = {
    "SpecialWeapon": "ability", "DeathWeapon": "death", "CrushWeapon": "crush",
    "CollideWeapon": "collision", "WeaponName": "effect", "SweepWeapon": "effect",
    "SingleFireWeapon": "effect", "ContinuousFireWeapon": "effect",
    "AirplaneCrashWeapon": "effect", "SoftLandingWeapon": "effect",
}


def expand_kind_of(value, defines, stack=()):
    """The base game uses references, aliases and one optional quoted suffix."""
    if not value.startswith("="):
        return value
    match = re.fullmatch(r"=\$(\w+)(?:\+'([^']*)')?", value)
    if not match or match[1] not in defines or match[1] in stack:
        raise ValueError(f"Invalid KindOf reference: {value}")
    name, suffix = match.groups()
    return expand_kind_of(defines[name], defines, (*stack, name)) + (suffix or "")


def objects(source):
    assets, paths = {}, {}
    defines = {d.attrib["name"]: d.attrib["value"]
               for file in ("GlobalData/GlobalDefines.xml", "BaseObjects/BaseEgg.xml")
               for d in _read(source / file).findall("Defines/Define")}
    folders = [source / f / d for f in FACTIONS for d in DIRECTORIES]
    folders += [source / "Neutral/Structures", source / "BaseObjects"]
    files = [p for folder in folders for p in folder.glob("*.xml")]
    # One campaign object inherits from a prop.
    files.append(source / "Soviet/Props/IronCurtainEffect.xml")
    for path in sorted(files):
        for obj in _read(path).findall("GameObject"):
            key = obj.attrib["id"]
            if key in assets:
                raise ValueError(f"Duplicate GameObject: {key}")
            if "KindOf" in obj.attrib:
                obj.set("KindOf", expand_kind_of(obj.attrib["KindOf"], defines))
            assets[key] = obj
            paths[key] = path.relative_to(source).as_posix()
    return assets, paths


def ancestors(assets, key):
    chain, seen = [], set()
    while key:
        if key in seen:
            raise ValueError(f"Cyclic GameObject inheritance: {key}")
        seen.add(key)
        chain.append(assets[key])
        key = chain[-1].get("inheritFrom")
    return reversed(chain)


def behaviors(source, obj):
    for item in obj.findall("Behaviors/*"):
        if item.tag == "include":
            path = item.attrib["href"].removeprefix("DATA:")
            doc = _read(source / path)
            if "child::*" in item.get("xpointer", ""):
                yield from doc
            else:
                yield doc
        else:
            yield item


def experience(source):
    levels = {e.attrib["id"]: e for e in _read(source / "GlobalData/ExperienceLevels.xml")
              if e.tag == "ExperienceLevelTemplate"}
    ranks = {}
    for identifier, row in levels.items():
        for target in row.findall("Target"):
            key = target.text.strip()
            rank = next(int(p.attrib["Rank"]) for p in ancestors(levels, identifier) if "Rank" in p.attrib)
            ranks[key] = max(rank - 1, ranks.get(key, 0))
    for rank, expected in enumerate(("Unit_Veteran", "Unit_Elite", "Unit_Heroic"), 2):
        if levels[f"ExperienceLevel_Rank{rank}"].findtext("AttributeModifier") != expected:
            raise ValueError(f"Unexpected rank modifier: {rank}")
    return ranks


def modifiers(source):
    fields = {"DAMAGE_MULT": "damage", "RATE_OF_FIRE": "rateOfFire", "RANGE": "range", "ARMOR": "armor"}
    result = {}
    for obj in _read(source / "GlobalData/AttributeModifier.xml").findall("AttributeModifier"):
        stats = {fields[m.get("Type")]: float(m.attrib["Value"].rstrip("%")) / 100
                 for m in obj.findall("Modifier") if m.get("Type") in fields}
        if flags := obj.get("ObjectStatusToSet"):
            stats["statuses"] = flags.split()
        if stats:
            result[obj.attrib["id"]] = stats
    return result


def slot_role(template):
    if "DummyWeapon" in template:
        return "dummy"
    if template.endswith(("Disguiser", "RepairWeapon", "PrismLink", "TeslaLinkGun")):
        return "support"
    return "combat"


def loadout(source, assets, key, path, ranks):
    modules, kinds = {}, set()
    rank = 0
    for obj in ancestors(assets, key):
        rank = ranks.get(obj.get("id"), rank)
        tokens = obj.get("KindOf", "").split()
        if any(t[0] not in "+-" for t in tokens):
            kinds.clear()
        for token in tokens:
            if token.startswith("-"):
                kinds.discard(token[1:])
            else:
                kinds.add(token.removeprefix("+"))
        for mod in (*behaviors(source, obj), *obj.findall("CrusherInfo")):
            index = (mod.tag, mod.get("id"))
            if mod.get(JOIN) == "Remove":
                modules.pop(index, None)
            else:
                modules[index] = mod

    slots, effects, upgrades = [], [], {}
    result = {"path": path, "kindOf": sorted(kinds), "maxVeterancy": rank, "slots": slots}
    for mod in modules.values():
        if mod.tag == "WeaponSetUpdate":
            for slot in mod:
                for w in slot.findall("Weapon"):
                    name = w.attrib["Template"]
                    if not name:  # Empty secondary turrets on JapanMechaKing.
                        continue
                    data = {"weapon": name, "role": slot_role(name), "slot": slot.tag,
                            "slotId": slot.get("ID"), "order": w.get("Ordering", "PRIMARY_WEAPON")}
                    for attr, field in (("ObjectStatus", "requires"), ("ForbiddenObjectStatus", "forbids")):
                        if w.get(attr):
                            data[field] = w.get(attr).split()
                    if w.get("Upgrade"):
                        data["upgrade"] = w.get("Upgrade")
                    slots.append(data)
        if mod.tag == "StatusBitsUpgrade" and mod.get("StatusToSet"):
            for trigger in mod.findall("TriggeredBy"):
                upgrades[trigger.text.strip()] = mod.get("StatusToSet").split()
        if mod.tag == "GarrisonContain" and "CAN_ATTACK" in mod.get("ObjectStatusOfContained", "").split():
            result["garrison"] = int(mod.attrib["ContainMax"])
        for node in mod.iter():
            for attr, role in EFFECTS.items():
                if not (weapon := node.get(attr)):
                    continue
                effect = {"weapon": weapon, "role": role, "module": mod.tag}
                if power := mod.get("SpecialPowerTemplate"):
                    effect["power"] = power
                for validation in (*mod.findall("ObjectStatusValidation"), *mod.findall("DieMuxData")):
                    for flag, field in (("RequiredStatus", "requires"), ("ExemptStatus", "forbids"),
                                        ("ForbiddenStatus", "forbids")):
                        if validation.get(flag):
                            effect[field] = validation.get(flag).split()
                if effect not in effects:
                    effects.append(effect)
    if effects:
        result["effects"] = effects
    needed = {s for slot in slots + effects for field in ("requires", "forbids") for s in slot.get(field, [])}
    triggers = {k: v for k, v in upgrades.items() if needed.intersection(v)}
    if triggers:
        result["statusUpgrades"] = triggers
    return result


def build(source):
    assets, paths = objects(source)
    levels = experience(source)
    weapons = load_weapons(source)
    entries = {}
    for name, path in sorted(paths.items()):
        if path.startswith("BaseObjects/") or "/Props/" in path:
            continue
        entries[name] = loadout(source, assets, name, path, levels)
        for section in ("slots", "effects"):
            for binding in entries[name].get(section, []):
                if binding["weapon"] not in weapons:
                    raise ValueError(f"Unknown weapon on {name}: {binding}")
    catalog = json.loads((CATALOG_DIR / "game-catalog.json").read_text(encoding="utf-8"))
    missing = {o["template"] for o in catalog["objects"]} - entries.keys()
    if missing != UNMAPPED:
        raise ValueError(f"Check unresolved catalog templates: {sorted(missing)}")
    return {"sourceRevision": REVISION, "unmapped": sorted(missing),
            "modifiers": modifiers(source), "loadouts": entries, "weapons": weapons}


def serialize(data):
    # One line per asset for compact, reviewable diffs on regeneration.
    def encode(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    rows = []
    for key, group in data.items():
        if isinstance(group, dict):
            content = ",\n".join(f"    {encode(k)}: {encode(v)}" for k, v in sorted(group.items()))
            value = "{\n" + content + "\n  }"
        else:
            value = encode(group)
        rows.append(f"  {encode(key)}: {value}")
    return "{\n" + ",\n".join(rows) + "\n}\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xml_root", type=Path, help="EA's Red Alert 3/Xml directory")
    parser.add_argument("--check", action="store_true", help="Compare against the checked-in snapshot")
    args = parser.parse_args()
    data = build(args.xml_root)
    output = CATALOG_DIR / "weapon-catalog.json"
    content = serialize(data)
    if args.check:
        if output.read_text(encoding="utf-8") != content:
            raise SystemExit(f"{output} is stale")
    else:
        output.write_text(content, encoding="utf-8", newline="\n")
    print(f"{len(data['loadouts'])} GameObjects, {len(data['weapons'])} weapons, "
          f"{sum(len(o['slots']) for o in data['loadouts'].values())} slot bindings.")
