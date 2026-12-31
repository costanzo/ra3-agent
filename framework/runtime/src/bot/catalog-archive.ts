import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { selectReplayCatalog } from '../../../sdk/src/catalog-source';

// Only the offline CLI opts in. Pin the file's digest across worker starts, even with a different cwd.
let archive: readonly string[] = [];

export function openReplayCatalog(file: string, expectedHash?: string) {
  const path = resolve(file);
  const pack = JSON.parse(readFileSync(path, 'utf8'));
  if (!pack?.data || !pack.version) throw new Error('游戏数据包缺少目录或版本');
  const hash = createHash('sha256').update(JSON.stringify(pack.data)).digest('hex');
  if (hash !== pack.version.contentHash || (expectedHash !== undefined && hash !== expectedHash))
    throw new Error('游戏数据包内容与摘要不一致');
  selectReplayCatalog(pack);
  archive = [path, hash];
}

export function replayCatalogArgs() {
  return archive;
}
