// Also copied to offline projects. Keep the reader independent of the SDK and user code.
import { open, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const limit = 16 * 1024;
const start = '/* ==RA3Bot==';
const end = '==/RA3Bot== */';
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function invalid(field) {
  throw new Error('bot.json 的 ' + field + ' 无效，请检查 bot.schema.json。');
}

function text(value, field, max) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > max || /[\u0000-\u001f]/.test(value)) {
    invalid(field);
  }
  return value.trim();
}

function validate(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid('根对象');
  const meta = {
    id: text(data.id, 'id', 128),
    name: text(data.name, 'name', 100),
    version: text(data.version, 'version', 64),
    description: text(data.description, 'description', 500),
  };
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(meta.id)) invalid('id');
  if (!version.test(meta.version)) invalid('version');
  if (data.author !== undefined) meta.author = text(data.author, 'author', 100);
  if (data.faction !== undefined) {
    if (!['allies', 'soviet', 'japan', 'any'].includes(data.faction)) invalid('faction');
    meta.faction = data.faction;
  }
  if (data.tags !== undefined) {
    if (!Array.isArray(data.tags) || data.tags.length > 16) invalid('tags');
    meta.tags = data.tags.map(tag => text(tag, 'tags', 32));
    if (new Set(meta.tags).size !== meta.tags.length) invalid('tags');
  }
  if (!Number.isSafeInteger(data.apiVersion) || data.apiVersion < 1) invalid('apiVersion');
  meta.apiVersion = data.apiVersion;
  if (data.homepage !== undefined) {
    const url = text(data.homepage, 'homepage', 512);
    if (!/^https?:\/\//.test(url) || !URL.canParse(url)) invalid('homepage');
    meta.homepage = url;
  }
  return meta;
}

export function metadataLabel(meta) {
  return meta.name + ' v' + meta.version;
}

export function metadataBanner(meta) {
  // A description containing */ must never terminate the comment and become code.
  const json = JSON.stringify(validate(meta), null, 2).replaceAll('*/', '*\\u002f');
  return start + '\n' + json + '\n' + end;
}

async function readPrefix(file) {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    return buffer.subarray(0, size);
  } finally {
    await handle.close();
  }
}

export async function readProjectMetadata(root) {
  const bytes = await readPrefix(join(root, 'bot.json')).catch(error => {
    if (error.code === 'ENOENT') throw new Error('项目缺少 bot.json，请使用当前模板补齐机器人信息。');
    throw error;
  });
  if (bytes.length > limit) throw new Error('bot.json 不能超过 16 KiB。');
  let data;
  try {
    data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('bot.json 不是有效的 JSON 文件。');
  }
  return validate(data);
}

function preamble(source) {
  return source.match(/^\uFEFF?(?:#![^\r\n]*\r?\n)?/)[0];
}

function header(source) {
  const body = source.slice(preamble(source).length).trimStart();
  if (!body.startsWith(start)) return;
  const close = body.indexOf('*/');
  if (close < 0 || !body.slice(0, close + 2).endsWith(end)) return;
  return {
    json: body.slice(start.length, close + 2 - end.length),
    length: source.length - body.length + close + 2,
  };
}

// Never import a script just to inspect its name. Only a leading metadata block counts.
export async function readScriptMetadata(file) {
  const block = header((await readPrefix(file)).toString('utf8'));
  if (!block) throw new Error('脚本缺少 RA3Bot 文件头，请使用当前模板重新构建。');
  let data;
  try {
    data = JSON.parse(block.json);
  } catch {
    throw new Error('RA3Bot 文件头不是有效的 JSON。');
  }
  return validate(data);
}

export async function embedBotMetadata(root, file) {
  const banner = metadataBanner(await readProjectMetadata(root));
  const source = await readFile(file, 'utf8');
  const prefix = preamble(source);
  const block = header(source);
  const body = block ? source.slice(block.length).replace(/^\r?\n/, '') : source.slice(prefix.length);
  await writeFile(file, prefix + banner + '\n' + body);
}
