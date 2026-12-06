"""Import desktop portraits from a local RA3 Steam installation."""

import argparse
from dataclasses import dataclass
import io
import json
from pathlib import Path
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
        asset = Asset(offset, size, texture_key)
        assets[name] = asset
        keys[type_id, instance_id] = asset
        offset += size

    if offset != bin_offset + bin_size:
        raise ValueError('The asset lengths do not match the instance stream.')
    return assets, keys


def import_portraits(archive_path: Path, include_buildings: bool) -> int:
    destinations = {}
    categories = ('unit', 'building') if include_buildings else ('unit',)
    for category in categories:
        mapping = json.loads((ASSETS / f'{category}-portrait-map.json').read_text(encoding='utf-8'))
        for name in mapping.values():
            # Empire cores and the buildings they deploy into share artwork.
            destinations.setdefault(name, ASSETS / f'{category}-portraits' / f'{name}.png')

    with archive_path.open('rb') as archive, TemporaryDirectory(dir=ASSETS) as staging_dir:
        members = big_members(archive)
        manifest = read_at(archive, *members[r'data\static.manifest'])
        bin_offset, bin_size = members[r'data\static.bin']
        if read_at(archive, bin_offset, 4) != manifest[4:8]:
            raise ValueError('The asset manifest and instance stream do not match.')
        assets, keys = read_manifest(manifest, bin_offset, bin_size)

        atlases = {}
        staging = Path(staging_dir)
        for name in sorted(destinations):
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

        for directory in {destination.parent for destination in destinations.values()}:
            directory.mkdir(exist_ok=True)
        for destination in destinations.values():
            (staging / destination.name).replace(destination)
    return len(destinations)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('game_directory', type=Path, help='the game folder opened from the Steam library')
    parser.add_argument('--buildings', action='store_true', help='also import playable and neutral building portraits')
    args = parser.parse_args()
    archive_path = args.game_directory / 'Data' / 'WBStatic.big'
    try:
        count = import_portraits(archive_path, args.buildings)
    except (OSError, ValueError, KeyError, struct.error) as error:
        parser.exit(1, f'Could not import portraits from {archive_path}: {error}\n')
    print(f'Imported {count} portraits into {ASSETS}.')


if __name__ == '__main__':
    main()
