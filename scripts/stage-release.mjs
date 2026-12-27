import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Only the two historical releases included the offline project and copies of the docs.
const legacyVersions = new Set(['v0.1.0', 'v0.1.1']);
const desktop = 'RA3-Agent.zip';
const checksum = (name, digest) => digest + '  ' + name;

async function sha256(path) {
  assert.ok((await lstat(path)).isFile(), '需要普通文件 ' + path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function descriptor(path) {
  assert.ok(path.endsWith('.json'), '需要发布清单 .json');
  const read = async file => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
  const json = await read(path);
  const notes = await read(path.slice(0, -5) + '.md');
  const data = JSON.parse(json);
  assert.match(data.version, /^v\d+\.\d+\.\d+$/);
  if (data.prerelease !== undefined) assert.equal(typeof data.prerelease, 'boolean', 'prerelease 需要布尔值');
  assert.match(data.revision, /^[a-f0-9]{40}$/);
  assert.ok(Number.isSafeInteger(data.botApiVersion) && data.botApiVersion > 0, '需要 Bot API 版本');
  for (const version of [data.sdkVersion, data.runnerVersion]) assert.match(version, /^\d+\.\d+\.\d+$/);
  const legacy = legacyVersions.has(data.version);
  const archives = legacy ? [desktop, 'allied-baseline.tar.gz'] : [desktop];
  assert.deepEqual(Object.keys(data.sha256).sort(), archives.toSorted(), '发布清单中的附件不匹配');
  const title = '# RA3 Agent ' + data.version + (data.prerelease ? ' 内测版' : '');
  assert.ok(notes.startsWith(title + '\n') && notes.includes(data.revision),
    '发布说明中的版本、内测标识或提交不匹配');
  const sums = archives.map(name => {
    const digest = data.sha256[name];
    assert.match(digest, /^[a-f0-9]{64}$/);
    const line = checksum(name, digest);
    assert.ok(notes.split('\n').includes(line), '发布说明中的摘要不匹配 ' + name);
    return line;
  });
  if (!legacy) {
    const removed = /(?:\]\((?:\.\/)?|\/releases\/download\/[^/\s]+\/)(?:allied-baseline\.tar\.gz|release\.json|RELEASE\.md)\b/i;
    assert.doesNotMatch(notes, removed, '发布说明不应链接到已移除的附件');
  }
  const files = legacy ? { 'release.json': json, 'RELEASE.md': notes } : {};
  for (const [name, text] of Object.entries(files)) {
    sums.push(checksum(name, createHash('sha256').update(text).digest('hex')));
  }
  return { data, archives, files: { ...files, SHA256SUMS: sums.join('\n') + '\n' } };
}

async function verify({ data, archives, files }, output) {
  assert.deepEqual((await readdir(output)).sort(), [...archives, ...Object.keys(files)].sort(),
    '发布目录存在多余或缺失的文件');
  for (const name of archives) {
    assert.equal(await sha256(join(output, name)), data.sha256[name], '发布包摘要不符 ' + name);
  }
  for (const [name, text] of Object.entries(files)) {
    const file = join(output, name);
    assert.ok((await lstat(file)).isFile(), '需要普通文件 ' + name);
    assert.equal(await readFile(file, 'utf8'), text, '发布文件不符 ' + name);
  }
}

export async function stageRelease(manifest, source, output) {
  const info = await descriptor(manifest);
  const { data, archives, files } = info;
  const revision = (await readFile(join(source, 'source.txt'), 'utf8')).trim();
  assert.equal(revision, data.revision, '冻结提交不匹配');
  const input = name => name === desktop ? join(source, 'windows', name) : join(source, name);
  for (const name of archives) {
    assert.equal(await sha256(input(name)), data.sha256[name], '冻结包摘要不符 ' + name);
  }

  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  for (const name of archives) {
    await copyFile(input(name), join(output, name), constants.COPYFILE_EXCL);
  }
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(output, name), text, { flag: 'wx' });
  }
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
