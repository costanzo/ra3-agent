import { randomUUID } from 'node:crypto';
import { ConfigFile } from './config-file';
import { createLlmClient, validateConfig, type LlmConfig } from '../../../../packages/llm/src';
import type { ModelProfile } from '../advisor-api';

interface Secrets {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
interface Stored {
  id: string;
  config: LlmConfig;
  encrypted?: string;
}

function binding(config: LlmConfig) {
  return config.protocol + '\n' + config.endpoint + '\n';
}

// The encrypted payload binds the key to its exact destination even if the surrounding JSON is edited.
export class AdvisorProfiles {
  private items: Stored[] = [];
  private readonly file: ConfigFile;
  constructor(
    path: string,
    private readonly secrets: Secrets,
  ) {
    this.file = new ConfigFile(path);
  }

  get list(): ModelProfile[] {
    return this.items.map(({ id, config, encrypted }) => ({ id, config, hasKey: !!encrypted }));
  }

  async load() {
    this.items = AdvisorProfiles.parse((await this.file.read()) ?? '[]');
  }

  private static parse(text: string): Stored[] {
    const rows: Stored[] = JSON.parse(text);
    if (!Array.isArray(rows) || rows.length > 32 || new Set(rows.map(r => r.id)).size !== rows.length) throw Error();
    return rows.map(({ id, config, encrypted }) => {
      if (
        typeof id !== 'string' ||
        !/^[\da-f-]{36}$/.test(id) ||
        (encrypted !== undefined && typeof encrypted !== 'string')
      )
        throw Error();
      return { id, config: validateConfig(config), encrypted };
    });
  }

  resolve(id: string) {
    const row = this.items.find(item => item.id === id);
    if (!row) throw Error();
    let key: string | undefined;
    if (row.encrypted) {
      const value = this.secrets.decryptString(Buffer.from(row.encrypted, 'base64'));
      const prefix = binding(row.config);
      if (!value.startsWith(prefix)) throw Error();
      key = value.slice(prefix.length);
    }
    createLlmClient(row.config, key);
    return { config: row.config, key };
  }

  private async commit(items: Stored[]) {
    await this.file.write(JSON.stringify(items));
    this.items = items;
  }

  async remove(id: string) {
    if (!this.items.some(item => item.id === id)) throw Error();
    await this.commit(this.items.filter(item => item.id !== id));
  }

  async save(id: string | undefined, input: unknown, key?: string) {
    const config = validateConfig(input);
    const prev = this.items.find(item => item.id === id);
    if ((id !== undefined && !prev) || (!prev && this.items.length >= 32)) throw Error();
    const reuse = prev && binding(prev.config) === binding(config) && key === undefined;
    if (reuse) key = this.resolve(prev.id).key;
    createLlmClient(config, key);
    if (key && !this.secrets.isEncryptionAvailable()) throw Error();
    const row = {
      config,
      id: prev?.id ?? randomUUID(),
      encrypted: key ? this.secrets.encryptString(binding(config) + key).toString('base64') : undefined,
    };
    await this.commit(prev ? this.items.map(item => (item === prev ? row : item)) : [...this.items, row]);
    return row.id;
  }
}
