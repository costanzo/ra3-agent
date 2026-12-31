import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { createBrotliDecompress } from 'node:zlib';

// Check decoded bytes before buffering a line, even when a compressed file has no newlines.
export async function* recordingLines(file, maxBytes = Infinity) {
  const source = createReadStream(file);
  const brotli = /\.br$/i.test(file) && createBrotliDecompress();
  // Consume the transform directly. Observe the pump immediately, including cancellation by the reader.
  const pump = brotli && pipeline(source, brotli).catch(error => error);
  const decoder = new StringDecoder('utf8');
  let bytes = 0, tail = '';
  try {
    for await (const chunk of brotli || source) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error('录制解压后过大，请用 SDK 命令行工具离线分析。');
      const lines = decoder.write(chunk).split('\n');
      lines[0] = tail + lines[0];
      tail = lines.pop();
      for (const line of lines) yield line.endsWith('\r') ? line.slice(0, -1) : line;
    }
    const failure = await pump;
    if (failure) throw failure;
    // Node can finish at the first Brotli stream and ignore trailing data.
    if (brotli && brotli.bytesWritten !== source.bytesRead) throw new Error('压缩录制包含多余数据。');
    tail += decoder.end();
    if (tail) yield tail;
  } catch (error) {
    if (error.code === 'Z_BUF_ERROR' || error.code?.startsWith('ERR__ERROR_') || error.code?.includes('BROTLI')) {
      throw new Error('压缩录制已损坏或不完整。');
    }
    throw error;
  } finally {
    await pump;
  }
}
