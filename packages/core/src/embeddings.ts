import { pipeline, env as xenv } from '@xenova/transformers';

/**
 * Embeddings run LOCALLY (all-MiniLM-L6-v2, 384-dim) via transformers.js.
 *
 * Why local: STACK.md allows exactly one external service — the Anthropic API —
 * and Anthropic has no embeddings endpoint. A hosted embedder (Voyage, OpenAI)
 * would break that rail. transformers.js does inference in-process: the model
 * weights are package data cached on disk after first run, not a service call.
 * The corpus is small, so this is fast and free.
 */
xenv.allowRemoteModels = true;
xenv.allowLocalModels = true;

export const EMBEDDING_DIM = 384;
const MODEL = 'Xenova/all-MiniLM-L6-v2';

let extractor: any;

async function getExtractor() {
  if (!extractor) {
    extractor = await pipeline('feature-extraction', MODEL, { quantized: true });
  }
  return extractor;
}

export async function embed(text: string): Promise<number[]> {
  const ex = await getExtractor();
  // mean-pool + normalize => cosine similarity is a dot product
  const out = await ex(text, { pooling: 'mean', normalize: true });
  return Array.from(out.data as Float32Array);
}

export async function embedAll(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (const t of texts) out.push(await embed(t));
  return out;
}
