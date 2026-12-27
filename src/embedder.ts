import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { resolveModelCacheDir } from './config.js';
import { LIMITS, type Embedder } from './types.js';

export function l2Normalize(values: Float32Array): Float32Array {
  let normSq = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    normSq += v * v;
  }
  if (normSq === 0) return values;
  const invNorm = 1 / Math.sqrt(normSq);
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    out[i] = values[i]! * invNorm;
  }
  return out;
}

export class LocalOnnxEmbedder implements Embedder {
  readonly modelName: string;
  readonly cacheDir: string;
  private extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

  constructor(cacheDir?: string, modelName?: string) {
    this.modelName = modelName?.trim() || process.env.VECTOR_MEMORY_MODEL?.trim() || LIMITS.DEFAULT_MODEL;
    this.cacheDir = cacheDir?.trim() || resolveModelCacheDir();
  }

  private getExtractor(): Promise<FeatureExtractionPipeline> {
    if (!this.extractorPromise) {
      env.cacheDir = this.cacheDir;
      env.allowLocalModels = true;
      const createPipeline = pipeline as unknown as (
        task: 'feature-extraction',
        model: string,
        options?: { dtype?: string },
      ) => Promise<FeatureExtractionPipeline>;
      this.extractorPromise = createPipeline('feature-extraction', this.modelName, {
        dtype: 'q8',
      }).catch((err: unknown) => {
        this.extractorPromise = null;
        throw err;
      });
    }
    return this.extractorPromise;
  }

  private isE5Model(): boolean {
    return /(?:^|\/)multilingual-e5-|e5-/i.test(this.modelName);
  }

  private async embedRaw(text: string): Promise<Float32Array> {
    const extractor = await this.getExtractor();
    const tensor = await extractor(text, { pooling: 'mean', normalize: true });
    const raw = tensor.data as Float32Array;
    return l2Normalize(new Float32Array(raw));
  }

  async embedPassage(text: string): Promise<Float32Array> {
    const prefixed = this.isE5Model() ? `passage: ${text}` : text;
    return this.embedRaw(prefixed);
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const prefixed = this.isE5Model() ? `query: ${text}` : text;
    return this.embedRaw(prefixed);
  }
}
