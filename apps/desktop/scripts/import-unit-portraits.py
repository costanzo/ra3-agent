"""Import desktop portraits from a local RA3 Steam installation."""

import argparse
from dataclasses import dataclass
import io
import json
from pathlib import Path
import re
import struct
from tempfile import TemporaryDirectory
from typing import BinaryIO

from PIL import Image


ASSETS = Path(__file__).resolve().parents[1] / 'assets'
BIG_HEADER = struct.Struct('>4sIII')
BIG_ENTRY = struct.Struct('>II')
MANIFEST_HEADER = struct.Struct('<BBH11I')
MANIFEST_ENTRY = struct.Struct('<12I')
ASSET_KEY = struct.Struct('<II')
PACKED_IMAGE = struct.Struct('<9I')


@dataclass(frozen=True)
class Asset:
    instance_id: int
    offset: int
    size: int
    texture_key: tuple[int, int] | None


def read_at(file: BinaryIO, offset: int, size: int) -> bytes:
    file.seek(offset)
    data = file.read(size)
    if len(data) != size:
        raise ValueError('The game archive ended unexpectedly.')
    return data


def big_members(file: BinaryIO) -> dict[str, tuple[int, int]]:
    magic, _, count, index_end = BIG_HEADER.unpack(read_at(file, 0, BIG_HEADER.size))
    if magic != b'BIG4' or index_end < BIG_HEADER.size:
        raise ValueError('Expected an EA BIG4 archive.')
    index = read_at(file, BIG_HEADER.size, index_end - BIG_HEADER.size)
    members = {}
    position = 0
    for _ in range(count):
        member = BIG_ENTRY.unpack_from(index, position)
        name_start = position + BIG_ENTRY.size
        name_end = index.index(b'\0', name_start)
        members[index[name_start:name_end].decode('ascii')] = member
        position = name_end + 1
    return members


def read_manifest(data: bytes, bin_offset: int, bin_size: int):
    (
        big_endian, linked, version, _, _, count, instance_size, _, _, _,
        references_size, manifest_names_size, names_size, source_names_size,
    ) = MANIFEST_HEADER.unpack_from(data)
    if (big_endian, linked, version) != (0, 1, 6) or instance_size + 4 != bin_size:
        raise ValueError('Expected the linked RA3 WorldBuilder asset stream.')

    references_start = MANIFEST_HEADER.size + count * MANIFEST_ENTRY.size
    references_end = references_start + references_size
    names_start = references_end + manifest_names_size
    names_end = names_start + names_size
    if names_end + source_names_size != len(data):
        raise ValueError('The asset manifest has inconsistent buffer sizes.')

    assets = {}
    keys = {}
    offset = bin_offset + 4  # The first four bytes are the manifest checksum.
    entries = memoryview(data)[MANIFEST_HEADER.size:references_start]
    for entry in MANIFEST_ENTRY.iter_unpack(entries):
        type_id, instance_id, _, _, ref_offset, ref_count, name_offset, _, size, _, _, _ = entry
        name_start = names_start + name_offset
        name_end = data.index(b'\0', name_start, names_end)
        name = data[name_start:name_end].decode('ascii')
        texture_key = None
        if name.startswith('PackedTextureImage:') and ref_count == 1:
            ref_start = references_start + ref_offset
            if ref_start + ASSET_KEY.size > references_end:
                raise ValueError(f'Invalid texture reference for {name}.')
            texture_key = ASSET_KEY.unpack_from(data, ref_start)
        asset = Asset(instance_id, offset, size, texture_key)
        assets[name] = asset
        keys[type_id, instance_id] = asset
        offset += size

    if offset != bin_offset + bin_size:
        raise ValueError('The asset lengths do not match the instance stream.')
    return assets, keys


def read_stream(archive: BinaryIO, stream: str):
    members = big_members(archive)
    manifest = read_at(archive, *members[f'data\\{stream}.manifest'])
    bin_offset, bin_size = members[f'data\\{stream}.bin']
    if read_at(archive, bin_offset, 4) != manifest[4:8]:
        raise ValueError('The asset manifest and instance stream do not match.')
    return read_manifest(manifest, bin_offset, bin_size)


def collect_templates(archive: BinaryIO, assets: dict[str, Asset], portraits: dict[int, str],
                      templates: dict[str, dict[str, str]], defaults: dict[str, str]) -> None:
    for name, asset in assets.items():
        if not name.startswith('GameObject:') or not asset.size:
            continue
        # RA3 1.12 GameObject stores the two portrait IDs at +148 and +152
        # relative to the block pointed to by the third word of the instance.
        block, = struct.unpack('<I', read_at(archive, asset.offset + 8, 4))
        if not block or block + 156 > asset.size:
            raise ValueError(f'Invalid GameObject block for {name}.')
        ids = struct.unpack('<II', read_at(archive, asset.offset + block + 148, 8))
        choices = [portraits[key] for key in ids if key in portraits]
        if not choices:
            continue
        type_id = f'0x{asset.instance_id:08X}'
        # The Sea-Wing's first entry is the airborne form.
        portrait = defaults.get(type_id, choices[0])
        if portrait not in choices:
            raise ValueError(f'Unexpected portrait for {name}: {portrait}.')
        templates[portrait][type_id] = name.removeprefix('GameObject:')


def import_portraits(archive_path: Path, include_buildings: bool) -> int:
    units = json.loads((ASSETS / 'unit-portrait-map.json').read_text(encoding='utf-8'))
    buildings = json.loads((ASSETS / 'building-portrait-map.json').read_text(encoding='utf-8'))
    # The Empire's mobile cores reference the same files as their deployed structures.
    unit_only = set(units.values()) - set(buildings.values())

    with archive_path.open('rb') as archive, TemporaryDirectory(dir=ASSETS) as staging_dir:
        assets, keys = read_stream(archive, 'static')
        staging = Path(staging_dir)
        names = set(units.values())
        if include_buildings:
            portraits = {asset.instance_id: name.removeprefix('PackedTextureImage:')
                         for name, asset in assets.items()
                         if re.fullmatch(r'PackedTextureImage:Portrait_\w+', name)}
            names.update(portraits.values())
            names.update(buildings.values())
            templates = {name: {} for name in names}
            defaults = units | buildings
            collect_templates(archive, assets, portraits, templates, defaults)
            with archive_path.with_name('WBData.big').open('rb') as world:
                objects, _ = read_stream(world, 'worldbuilder')
                collect_templates(world, objects, portraits, templates, defaults)
            (staging / 'portrait-templates.json').write_text(
                json.dumps(templates, indent=2, sort_keys=True) + '\n', encoding='utf-8', newline='\n')

        atlases = {}
        for name in sorted(names):
            portrait = assets['PackedTextureImage:' + name]
            texture = keys[portrait.texture_key]
            if texture not in atlases:
                payload = read_at(archive, texture.offset, texture.size)
                pointer, length = struct.unpack_from('<II', payload, 4)
                dds = payload[pointer:pointer + length]
                if len(dds) != length or not dds.startswith(b'DDS '):
                    raise ValueError(f'Invalid atlas texture for {name}.')
                with Image.open(io.BytesIO(dds)) as image:
                    atlases[texture] = image.convert('RGBA')

            atlas = atlases[texture]
            packed = read_at(archive, portrait.offset, portrait.size)
            _, _, width, height, x, y, atlas_width, atlas_height, rotated = PACKED_IMAGE.unpack(packed)
            if (rotated or not width or not height or atlas.size != (atlas_width, atlas_height)
                    or x + width > atlas_width or y + height > atlas_height):
                raise ValueError(f'Invalid atlas rectangle for {name}.')
            atlas.crop((x, y, x + width, y + height)).save(staging / f'{name}.png')

        for name in names:
            directory = ASSETS / ('unit-portraits' if name in unit_only else 'building-portraits')
            directory.mkdir(exist_ok=True)
            (staging / f'{name}.png').replace(directory / f'{name}.png')
        if include_buildings:
            (staging / 'portrait-templates.json').replace(ASSETS / 'portrait-templates.json')
    return len(names)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('game_directory', type=Path, help='the game folder opened from the Steam library')
    parser.add_argument('--buildings', action='store_true', help='import all object portraits and their template IDs')
    args = parser.parse_args()
    archive_path = args.game_directory / 'Data' / 'WBStatic.big'
    try:
        count = import_portraits(archive_path, args.buildings)
    except (OSError, ValueError, KeyError, struct.error) as error:
        parser.exit(1, f'Could not import portraits from {archive_path}: {error}\n')
    print(f'Imported {count} portraits into {ASSETS}.')


if __name__ == '__main__':
    main()
