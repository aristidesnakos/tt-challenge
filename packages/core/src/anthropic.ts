import Anthropic from '@anthropic-ai/sdk';
import { anthropicKey, env } from './env.ts';

/**
 * Anthropic client factory — the only external service in the build (STACK.md).
 *
 * Constructed lazily on first use. The ingest pipeline (worker, seed script)
 * imports from @brain/core too and must run with no key present: reading the
 * key at module load would break `make up` + seed for anyone who hasn't pasted
 * a key yet, even though chunking and embedding are entirely local.
 */
let client: Anthropic | undefined;

export function anthropic(): Anthropic {
  if (!client) client = new Anthropic({ apiKey: anthropicKey() });
  return client;
}

export function anthropicModel(): string {
  return env.anthropicModel;
}

/** True when a key is configured. Lets the API degrade honestly (503 + reason)
 *  instead of throwing an opaque 500 on the first chat request. */
export function hasAnthropicKey(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}
