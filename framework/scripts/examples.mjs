import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { readProjectMetadata } from './bot-metadata.mjs';
import { validExampleId } from './bot-kit.mjs';

// Only source projects are discovered here. Never execute an example to inspect it.
export async function discoverExamples(root) {
  const examples = [];
  const ids = new Set();
  for (const dir of await readdir(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const id = dir.name;
    const folder = join(root, id);
    const metadata = await readProjectMetadata(folder);
    if (!metadata) continue;
    if (!validExampleId(id) || ids.has(metadata.id.toLowerCase())) throw new Error('机器人目录或 ID 重复或无效 ' + id);
    ids.add(metadata.id.toLowerCase());
    const { distribution = {} } = JSON.parse((await readFile(join(folder, 'bot.json'), 'utf8')).replace(/^\uFEFF/, ''));
    if (
      !distribution ||
      typeof distribution !== 'object' ||
      Array.isArray(distribution) ||
      Object.keys(distribution).some(key => !['builtin', 'standalone', 'order'].includes(key))
    )
      throw new Error('无效的分发配置 ' + id);
    const { builtin = true, standalone = builtin, order = 100 } = distribution;
    if (
      typeof builtin !== 'boolean' ||
      typeof standalone !== 'boolean' ||
      !Number.isSafeInteger(order) ||
      (standalone && !builtin)
    )
      throw new Error('无效的分发配置 ' + id);
    examples.push({ id, metadata, builtin, standalone, order });
  }
  return examples.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id, 'en'));
}

// Preserve nested sources. Resolve imports against the scanned file set so a relative path
// cannot copy arbitrary files out of the repository or follow a symlink.
async function sources(root, examples) {
  const files = new Map();
  async function visit(dir) {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const name = dir + '/' + entry.name;
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile() && name.endsWith('.ts')) files.set(name, await readFile(join(root, name), 'utf8'));
    }
  }
  for (const { id } of examples) await visit(id + '/src');
  return files;
}

function projectFiles(id, sources) {
  const prefix = id + '/src/';
  const output = new Map();
  const pathFor = path => (path.startsWith(prefix) ? path.slice(prefix.length) : '_shared/' + path);
  const queue = new Set(
    Array.from(sources.keys())
      .filter(file => file.startsWith(prefix))
      .sort(),
  );
  if (!queue.has(prefix + 'bot.ts')) throw new Error('缺少入口 ' + prefix + 'bot.ts');
  for (const source of queue) {
    const destination = pathFor(source);
    if (output.has(destination)) throw new Error('共享源码路径冲突 ' + destination);
    let code = sources.get(source);
    for (const { fileName, pos } of ts.preProcessFile(code).importedFiles.reverse()) {
      if (fileName === '@ra3-agent/sdk') continue;
      if (!/^\.\.?\//.test(fileName)) throw new Error(source + ' 引用了非公开依赖 ' + fileName);
      const base = posix.join(posix.dirname(source), fileName.replace(/\.js$/, ''));
      const dependency = [base + '.ts', base + '/index.ts', base + '.d.ts'].find(name => sources.has(name));
      if (!dependency) throw new Error(source + ' 找不到依赖 ' + fileName);
      queue.add(dependency);
      if (source.startsWith(prefix) === dependency.startsWith(prefix)) continue;
      const path = posix.relative(posix.dirname(destination), pathFor(dependency)).replace(/(\.d)?\.ts$/, '');
      const specifier = (path.startsWith('.') ? path : './' + path) + (fileName.endsWith('.js') ? '.js' : '');
      code = code.slice(0, pos + 1) + specifier + code.slice(pos + 1 + fileName.length);
    }
    output.set(destination, code);
  }
  return output;
}

export async function packExamples(root, kit) {
  const examples = await discoverExamples(root);
  const files = await sources(root, examples);
  const templates = {},
    sourcesByTemplate = {},
    builtins = [],
    standalone = [];
  for (const { id, metadata, builtin, standalone: copy } of examples) {
    const { name, description, faction, tags, apiVersion } = metadata;
    templates[id] = { name, description, faction, tags, apiVersion };
    if (builtin) builtins.push(id);
    if (copy) standalone.push(id);
    const project = projectFiles(id, files);
    sourcesByTemplate[id] = [];
    for (const [source, content] of project) {
      // Retain the existing documentation links to single-file examples.
      const packed = project.size === 1 ? id + '.ts' : 'sources/' + id + '/' + source;
      const output = join(kit, packed);
      await mkdir(posix.dirname(packed) === '.' ? kit : join(kit, posix.dirname(packed)), { recursive: true });
      await writeFile(output, content);
      sourcesByTemplate[id].push([source, packed]);
    }
  }
  return { templates, sources: sourcesByTemplate, builtins, standalone };
}
