import { basename } from 'node:path';
import { metadataLabel, readScriptMetadata } from '../../../../scripts/bot-metadata.mjs';
import { apiVersion } from '../../../sdk/src';

/** Inspect once per run, before opening a recording or starting a worker. */
export async function describeScript(entry: string) {
  const metadata = await readScriptMetadata(entry);
  const label = metadata ? metadataLabel(metadata) : basename(entry);
  if (metadata?.apiVersion !== undefined && metadata.apiVersion !== apiVersion) {
    throw new Error(`${label} 需要 Bot API v${metadata.apiVersion}，当前宿主支持 v${apiVersion}。`);
  }
  return { metadata, label };
}
