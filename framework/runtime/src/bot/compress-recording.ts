import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, open, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { constants, createBrotliCompress, createBrotliDecompress } from 'node:zlib';

// Publish only after reading back the saved bytes. A crash before publication leaves the JSONL usable.
export async function compressRecording(file: string, { replace = false } = {}) {
  if (!/\.jsonl$/i.test(file)) throw new Error('请选择未压缩的 JSONL 录制。');
  const original = await lstat(file, { bigint: true });
  if (!original.isFile() || !original.size) throw new Error('录制文件为空或无效。');
  const destination = file + '.br';
  const temporary = destination + '.' + randomUUID() + '.tmp';
  const output = await open(temporary, 'wx', 0o600);
  try {
    const hash = createHash('sha256');
    const source = createReadStream(file);
    source.on('data', chunk => hash.update(chunk));
    await pipeline(
      source,
      createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
      output.createWriteStream({ flush: true }),
    );
    const check = createHash('sha256');
    await pipeline(createReadStream(temporary), createBrotliDecompress(), async chunks => {
      for await (const chunk of chunks) check.update(chunk);
    });
    if (BigInt(source.bytesRead) !== original.size || !hash.digest().equals(check.digest())) {
      throw new Error('压缩录制校验失败。');
    }

    const current = await lstat(file, { bigint: true });
    if (
      !current.isFile() ||
      current.dev !== original.dev ||
      current.ino !== original.ino ||
      current.size !== original.size ||
      current.ctimeNs !== original.ctimeNs ||
      current.mtimeNs !== original.mtimeNs
    ) {
      throw new Error('压缩期间原录制发生变化，已保留原文件。');
    }
    // Unlike rename(), link() cannot overwrite another recording at the final path.
    await link(temporary, destination);
    if (replace) await unlink(file);
    return destination;
  } finally {
    await output.close();
    await unlink(temporary);
  }
}
