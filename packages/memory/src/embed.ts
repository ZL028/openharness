import type { MemoryStore } from './store.ts'

export interface Embedder {
  embed(texts: string[]): Promise<Float32Array[]>
}

const MODEL = 'Xenova/bge-small-zh-v1.5'

let loading: Promise<Embedder | null> | undefined
let ready: Embedder | null = null

/**
 * The local embedding model (bge-small-zh, ~25 MB quantised, downloaded once through hf-mirror into
 * `cacheDir`). Loaded lazily in the background; until it is ready, or if it cannot load, memory
 * recall simply falls back to keyword search. Nothing leaves the machine.
 */
export function warmEmbedder(cacheDir: string): Promise<Embedder | null> {
  loading ??= (async () => {
    // Tests and opted-out installs stay keyword-only and never download the model.
    if (process.env.VITEST || process.env.OPENHARNESS_NO_EMBED) return null
    try {
      const { env, pipeline } = await import('@huggingface/transformers')
      env.remoteHost = process.env.HF_ENDPOINT ? `${process.env.HF_ENDPOINT.replace(/\/$/, '')}/` : 'https://hf-mirror.com/'
      env.cacheDir = cacheDir
      const extract = await pipeline('feature-extraction', MODEL, { dtype: 'q8' })
      ready = {
        async embed(texts) {
          if (!texts.length) return []
          const output = await extract(texts, { pooling: 'cls', normalize: true })
          const [count, dims] = output.dims as [number, number]
          const data = output.data as Float32Array
          return Array.from({ length: count }, (_, i) => data.slice(i * dims, (i + 1) * dims))
        },
      }
      return ready
    } catch {
      return null
    }
  })()
  return loading
}

/** The embedder if it has finished loading (never waits). */
export function readyEmbedder(): Embedder | null {
  return ready
}

/** Embeds a query for recall when the model is ready; starts loading it otherwise. */
export async function embedQuery(text: string, cacheDir: string): Promise<Float32Array | null> {
  const embedder = ready
  if (!embedder) {
    void warmEmbedder(cacheDir)
    return null
  }
  try {
    return (await embedder.embed([text.slice(0, 512)]))[0] ?? null
  } catch {
    return null
  }
}

let filling = false

/** Computes missing memory embeddings in the background (one batch at a time). */
export async function embedPending(store: MemoryStore, cacheDir: string): Promise<void> {
  if (filling) return
  const embedder = ready ?? (await warmEmbedder(cacheDir))
  if (!embedder) return
  filling = true
  try {
    for (let batch = store.pendingEmbeddings(32); batch.length; batch = store.pendingEmbeddings(32)) {
      const vectors = await embedder.embed(batch.map((m) => m.content))
      batch.forEach((m, i) => vectors[i] && store.setEmbedding(m.id, vectors[i]))
    }
  } catch {
    // keyword search still works
  } finally {
    filling = false
  }
}
