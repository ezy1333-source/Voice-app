import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';

export interface Secrets {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
}

// Key Vault, reached with the Function app's managed identity. Values are
// cached for five minutes so a busy minute doesn't mean many vault reads.
export class KeyVaultSecrets implements Secrets {
  private client: SecretClient;
  private cache = new Map<string, { value: string | null; until: number }>();

  constructor(vaultUrl: string, private allowed: readonly string[]) {
    this.client = new SecretClient(vaultUrl, new DefaultAzureCredential());
  }

  async get(name: string) {
    if (!this.allowed.includes(name)) throw new Error('secret_not_allowed');
    const hit = this.cache.get(name);
    if (hit && hit.until > Date.now()) return hit.value;
    let value: string | null = null;
    try {
      value = (await this.client.getSecret(name)).value ?? null;
    } catch (e: any) {
      if (e?.statusCode !== 404) throw e;
    }
    if (value === 'unset') value = null; // placeholder written by the infrastructure template
    this.cache.set(name, { value, until: Date.now() + 5 * 60_000 });
    return value;
  }

  async set(name: string, value: string) {
    if (!this.allowed.includes(name)) throw new Error('secret_not_allowed');
    await this.client.setSecret(name, value);
    this.cache.set(name, { value, until: Date.now() + 5 * 60_000 });
  }
}

export class MemorySecrets implements Secrets {
  constructor(public values: Record<string, string> = {}, private allowed?: readonly string[]) {}
  async get(name: string) {
    if (this.allowed && !this.allowed.includes(name)) throw new Error('secret_not_allowed');
    return this.values[name] ?? null;
  }
  async set(name: string, value: string) {
    if (this.allowed && !this.allowed.includes(name)) throw new Error('secret_not_allowed');
    this.values[name] = value;
  }
}
