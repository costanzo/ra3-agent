"""Extract Red Alert 3 weapon templates from EA's base game XML (no mission overrides)."""

from copy import deepcopy
from functools import lru_cache
from pathlib import Path
import xml.etree.ElementTree as ET


JOIN = "{uri:ea.com:eala:asset:instance}joinAction"
TIMINGS = {
    "FiringDuration": "firing", "ClipReloadTime": "reload",
    "PreAttackDelay": "windup", "DelayBetweenShots": "between",
}
# The other standalone WeaponTemplate declarations outside GlobalData/Weapon.xml.
# CampaignOverrides and EP1 replace base-game definitions and must not be merged in.
EXTRA_FILES = (
    "BaseObjects/BaseExplodingPropVehicle.xml",
    "BaseObjects/BaseMountRushmoreHead.xml",
    "Japan/Units_SinglePlayerCampaign/JapanEmperorMecha.xml",
    "Civilian/Brighton_Beach_BB/Buildings/BB_EuropeCoastalGun.xml",
    "Civilian/Kremlin_KR/Buildings/KR_ArtilleryDome.xml",
    "Civilian/Santa_Monica_SA/Buildings/SA_ObservatoryDefensiveGun.xml",
)


def _read(path):
    root = ET.parse(path).getroot()
    for element in root.iter():
        element.tag = element.tag.split("}")[-1]
    return root


def _projectile_payloads(xml_root):
    """Resolve delayed projectiles (MIRVs and magnetic bombs) with a single death weapon."""
    payloads = {}
    for faction in ("Allied", "Japan", "Soviet"):
        for path in (xml_root / faction / "Props").glob("*.xml"):
            for obj in _read(path).findall("GameObject"):
                if "PROJECTILE" not in obj.get("KindOf", "").split():
                    continue
                death = obj.findall("Behaviors/FireWeaponWhenDead")
                if len(death) == 1 and death[0].get("InitiallyActive") == "true":
                    payloads[obj.attrib["id"]] = death[0].attrib["DeathWeapon"]
    # A WeaponOCLNugget can create a projectile indirectly.
    lists = xml_root / "GlobalData/ObjectCreationLists.xml"
    if lists.exists():
        for creation in _read(lists).findall("ObjectCreationList"):
            objects = creation.findall("CreateObject/CreateObject")
            if len(objects) == 1 and objects[0].text.strip() in payloads:
                payloads[creation.attrib["id"]] = payloads[objects[0].text.strip()]
    return payloads


def _merge(parent, child):
    """Merge singletons and named nuggets, preserving repeated anonymous projectiles."""
    parent.attrib.update(child.attrib)
    for node in child:
        key = node.get("id")
        existing = None
        if key or node.tag in TIMINGS or node.tag in ("Nuggets", "WeaponAiHintInfo"):
            existing = next((n for n in parent if n.tag == node.tag and n.get("id") == key), None)
        action = node.get(JOIN)
        if existing is not None and action in ("Remove", "Replace"):
            parent.remove(existing)
            existing = None
        if action != "Remove":
            if existing is None:
                parent.append(deepcopy(node))
            else:
                _merge(existing, node)


def _number(raw):
    # Time attributes use seconds or milliseconds, including values such as ".5s".
    value = float(raw[:-2]) / 1000 if raw.endswith("ms") else float(raw.removesuffix("s"))
    return int(value) if value.is_integer() else value


def _damage(source, weapon, nugget):
    # Owner-only effects can carry a nominal Damage (e.g. JapanBalloonBombSuicideWeapon).
    # Never attribute that value to a target.
    if nugget.get("OnlyKillOwnerWhenTriggered", "").lower() == "true":
        return None
    part = {"source": source, "mechanism": nugget.tag,
            "type": nugget.get("DamageType", "UNDEFINED")}
    if nugget.tag == "StripMaxHealthPercentNugget":
        part.update(value=_number(nugget.attrib["AmountToStrip"].removesuffix("%")),
                    unit="percentMaxHealth")
    elif nugget.tag == "SecondaryDamageNugget":
        part.update(value=_number(nugget.attrib["Amount"]), unit="secondary")
    elif "Damage" in nugget.attrib:
        part["value"] = _number(nugget.attrib["Damage"])
    else:
        return None
    for attr, field in (("Radius", "radius"), ("MinRadius", "minRadius"),
                        ("DamageTaperOff", "damageTaperOff"), ("LineWidth", "lineWidth"),
                        ("DelayTimeSeconds", "delay"), ("DamageInterval", "interval"),
                        ("DamageDuration", "duration")):
        if attr in nugget.attrib:
            part[field] = _number(nugget.attrib[attr])
    if arc := nugget.get("DamageArc"):
        part["arcDegrees"] = _number(arc.removesuffix("d"))
    # These properties belong to the actual warhead, which can differ from the launcher.
    if affects := weapon.get("RadiusDamageAffects"):
        part["radiusAffects"] = affects.split()
    if weapon.get("DamageDealtAtSelfPosition", "").lower() == "true":
        part["atSelfPosition"] = True
    for scalar in nugget.findall("DamageScalarDetails"):
        part.setdefault("targetScalars", []).append({
            "multiplier": _number(scalar.attrib["Scalar"].removesuffix("%")) / 100,
            "filter": _object_filter(source, scalar.tag, scalar.find("Filter")),
        })
    return part


def _object_filter(source, mechanism, node):
    # Include and Exclude are KindOf masks; IncludeThing and ExcludeThing name templates.
    result = {"source": source, "mechanism": mechanism, "rule": node.get("Rule", "NONE")}
    for key, field in (("Include", "include"), ("Exclude", "exclude"),
                       ("Relationship", "relationship"), ("StatusBitFlags", "status"),
                       ("StatusBitFlagsExclude", "forbiddenStatus")):
        if flags := node.get(key):
            result[field] = flags.split()
    for tag, field in (("IncludeThing", "includeThings"), ("ExcludeThing", "excludeThings")):
        if things := node.findall(tag):
            result[field] = [el.text.strip() for el in things]
    return result


def _target_filter(source, nugget):
    node = nugget.find("SpecialObjectFilter")
    if node is None:
        if not nugget.get("ForbiddenTargetObjectStatus"):
            return None
        node = ET.Element("SpecialObjectFilter")
    result = _object_filter(source, nugget.tag, node)
    if forbidden := nugget.get("ForbiddenTargetObjectStatus"):
        result.setdefault("forbiddenStatus", []).extend(forbidden.split())
    return result


def _stats(node):
    # Defaults from EA Schemas/AssetTypeWeaponTemplate.xsd. ClipSize 0 also
    # represents UNLIMITED_CLIP_SIZE in GlobalData/GlobalDefines.xml.
    result = {
        "range": _number(node.get("AttackRange", "0")),
        "minRange": _number(node.get("MinimumAttackRange", "0")),
        "targets": node.get("RequiredAntiMask", "ANTI_GROUND ANTI_WATER ANTI_STRUCTURE").split(),
        "forbiddenTargets": node.get("ForbiddenAntiMask", "").split(),
        "incompatibleModifiers": [n.text.strip() for n in node.findall("IncompatibleAttributeModifier")],
        "clip": _number(node.get("ClipSize", "0")),
        "timings": {
            field: [_number(timing.attrib[k]) for k in ("MinSeconds", "MaxSeconds")]
            for tag, field in TIMINGS.items() if (timing := node.find(tag)) is not None
        },
    }
    for key, field, parse in (
        ("RequiredFiringObjectStatus", "requiredStatus", str.split),
        ("ForbiddenFiringObjectStatus", "forbiddenStatus", str.split),
        ("ScaleAttackRangeByAmmoRemaining", "scaleRangeByAmmo", lambda s: s.lower() == "true"),
        ("ContinueAttackRange", "continueRange", _number),
        ("CanFireWhileMoving", "canFireWhileMoving", lambda s: s.lower() == "true"),
        ("PreAttackType", "windupType", str),
        ("AutoReloadsClip", "reloadType", str),
    ):
        if key in node.attrib:
            result[field] = parse(node.attrib[key])
    if any(n.get("OnlyKillOwnerWhenTriggered", "").lower() == "true" for n in node.findall("Nuggets/*")):
        result["killsOwner"] = True
    return result


def load_weapons(xml_root: Path) -> dict[str, dict]:
    """Return resolved stats by WeaponTemplate ID, with timings in seconds."""
    globals_xml = _read(xml_root / "GlobalData/GlobalDefines.xml")
    defines = {d.attrib["name"]: d.attrib["value"] for d in globals_xml.findall("Defines/Define")}
    payloads = _projectile_payloads(xml_root)
    templates = {}
    files = ["GlobalData/Weapon.xml", *(p for p in EXTRA_FILES if (xml_root / p).is_file())]
    for filename in files:
        root = _read(xml_root / filename)
        local = defines | {d.attrib["name"]: d.attrib["value"] for d in root.findall("Defines/Define")}
        if filename == "GlobalData/Weapon.xml":
            defines = local
        for weapon in root.findall("WeaponTemplate"):
            identifier = weapon.attrib["id"]
            if identifier in templates:
                raise ValueError(f"Duplicate weapon {identifier}")
            for element in weapon.iter():
                for key, value in element.attrib.items():
                    if value.startswith("=$"):
                        element.attrib[key] = local[value[2:]]
            templates[identifier] = weapon

    @lru_cache(maxsize=None)
    def resolve(identifier, ancestors=()):
        if identifier in ancestors or identifier not in templates:
            raise ValueError(f"Invalid weapon reference: {' -> '.join((*ancestors, identifier))}")
        weapon = templates[identifier]
        if base := weapon.get("inheritFrom"):
            merged = deepcopy(resolve(base, (*ancestors, identifier)))
            _merge(merged, weapon)
            return merged
        return weapon

    def effects(identifier, filters, path=(), inherited=None):
        if identifier in path:
            raise ValueError(f"Cyclic warhead: {' -> '.join((*path, identifier))}")
        node = resolve(identifier)
        damage, modifiers = [], []
        for nugget in node.findall("Nuggets/*"):
            criteria = dict(inherited or {})
            if condition := _target_filter(identifier, nugget):
                if "filter" in criteria:
                    condition["parent"] = criteria["filter"]
                criteria["filter"] = len(filters)
                filters.append(condition)
            for tag in ("RequiredUpgrade", "ForbiddenUpgrade"):
                if upgrade := nugget.findtext(tag):
                    criteria[tag[0].lower() + tag[1:]] = upgrade.strip()
            if part := _damage(identifier, node, nugget):
                damage.append(part | criteria)
            if modifier := nugget.get("AttributeModifierName"):
                modifiers.append({"id": modifier, **criteria})
            ref = nugget.get("WarheadTemplate") or nugget.get("Weapon")
            delayed = payloads.get(nugget.get("ProjectileTemplate") or nugget.get("WeaponOCL"))
            for payload in (ref, delayed):
                if not payload:
                    continue
                parts, buffs = effects(payload, filters, (*path, identifier), criteria)
                damage.extend(parts)
                modifiers.extend(buffs)
        hint = node.find("WeaponAiHintInfo")
        if not damage and hint is not None and (ref := hint.get("UseAsWarheadForDamageCalculations")):
            damage, _ = effects(ref, filters, (*path, identifier), inherited)
            for part in damage:
                part["estimate"] = True
        return damage, modifiers

    result = {}
    for identifier in sorted(templates):
        stats = _stats(resolve(identifier))
        filters = []
        stats["damage"], modifiers = effects(identifier, filters)
        if modifiers:
            stats["modifiers"] = modifiers
        if filters:
            stats["filters"] = filters
        result[identifier] = stats
    return result
