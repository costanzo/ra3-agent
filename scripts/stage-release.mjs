import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const desktop = 'RA3-Agent.zip';
const checksum = 'SHA256SUMS';

async function sha256(path) {
  assert.ok((await lstat(path)).isFile(), '需要普通文件 ' + path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function descriptor(path) {
  assert.ok(path.endsWith('.json'), '需要发布清单 .json');
  const read = async file => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
  const data = JSON.parse(await read(path));
  const notes = await read(path.slice(0, -5) + '.md');
  assert.match(data.version, /^v\d+\.\d+\.\d+$/);
  if (data.prerelease !== undefined) assert.equal(typeof data.prerelease, 'boolean', 'prerelease 需要布尔值');
  assert.match(data.revision, /^[a-f0-9]{40}$/);
  assert.ok(Number.isSafeInteger(data.botApiVersion) && data.botApiVersion > 0, '需要 Bot API 版本');
  const packageVersion = /^\d+\.\d+\.\d+$/;
  assert.match(data.sdkVersion, packageVersion, '需要 SDK 版本');
  // Historical Bot API v1 releases shipped a separate Runner.
  if (data.botApiVersion === 1 || data.runnerVersion !== undefined)
    assert.match(data.runnerVersion, packageVersion, '需要有效的 Runner 版本');
  assert.deepEqual(Object.keys(data.sha256), [desktop], '发布清单中的附件不匹配');
  const title = '# RA3 Agent ' + data.version + (data.prerelease ? ' 内测版' : '');
  assert.ok(notes.startsWith(title + '\n') && notes.includes(data.revision),
    '发布说明中的版本、内测标识或提交不匹配');
  const digest = data.sha256[desktop];
  assert.match(digest, /^[a-f0-9]{64}$/);
  const line = digest + '  ' + desktop;
  assert.ok(notes.split('\n').includes(line), '发布说明中的摘要不匹配 ' + desktop);
  const removed = /(?:\]\((?:\.\/)?|\/releases\/download\/[^/\s]+\/)(?:allied-baseline\.tar\.gz|release\.json|RELEASE\.md)\b/i;
  assert.doesNotMatch(notes, removed, '发布说明不应链接到已移除的附件');
  return { revision: data.revision, digest, sums: line + '\n' };
}

async function verify({ digest, sums }, output) {
  assert.deepEqual((await readdir(output)).sort(), [desktop, checksum], '发布目录存在多余或缺失的文件');
  assert.equal(await sha256(join(output, desktop)), digest, '发布包摘要不符 ' + desktop);
  const file = join(output, checksum);
  assert.ok((await lstat(file)).isFile(), '需要普通文件 ' + checksum);
  assert.equal(await readFile(file, 'utf8'), sums, '发布文件不符 ' + checksum);
}

export async function stageRelease(manifest, source, output) {
  const info = await descriptor(manifest);
  const revision = (await readFile(join(source, 'source.txt'), 'utf8')).trim();
  assert.equal(revision, info.revision, '冻结提交不匹配');
  const input = join(source, 'windows', desktop);
  assert.equal(await sha256(input), info.digest, '冻结包摘要不符 ' + desktop);

  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  await copyFile(input, join(output, desktop), constants.COPYFILE_EXCL);
  await writeFile(join(output, checksum), info.sums, { flag: 'wx' });
  await verify(info, output);
}

export async function checkRelease(manifest, output) {
  await verify(await descriptor(manifest), output);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [first, second, output, ...extra] = process.argv.slice(2);
  if (!output || extra.length) throw new Error('用法：node scripts/stage-release.mjs <清单.json> <冻结目录> <新目录> 或 --check <清单.json> <发布目录>');
  if (first === '--check') await checkRelease(second, output);
  else await stageRelease(first, second, output);
  console.log('已核对发布文件', resolve(output));
}
