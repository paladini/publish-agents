import { fetchDevtoArticle, heroImageUrl } from './devto-api.js';
import { PublishError } from './errors.js';
import { runPipeline, type PipelineOptions, type PublishReport } from './pipeline.js';

export type PublishFromDevtoOptions = PipelineOptions & {
  devtoUrl: string;
  /** Alias for mode "publish". */
  publish?: boolean;
  /** Expected canonical link; defaults to the article's own. */
  canonicalUrl?: string;
};

/** Save as draft (default), publish or schedule a public DEV.to article on Medium. Never throws. */
export async function publishFromDevto(options: PublishFromDevtoOptions): Promise<PublishReport> {
  const { devtoUrl, publish, canonicalUrl, ...pipeline } = options;
  if (publish && !pipeline.mode && !pipeline.scheduleAt) pipeline.mode = 'publish';
  return runPipeline(async () => {
    const article = await fetchDevtoArticle(devtoUrl).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      throw new PublishError(message, {
        code: 'devto_fetch_failed',
        retryable: !/Invalid DEV\.to URL|returned 404|body_markdown/.test(message),
      });
    });
    return {
      key: article.url,
      title: article.title,
      markdown: article.body_markdown,
      description: article.description,
      tags: article.tags,
      cover: heroImageUrl(article),
      importUrl: article.url,
      canonicalUrl: canonicalUrl ?? article.canonical_url,
    };
  }, pipeline);
}

/** @deprecated Use publishFromDevto */
export const crosspostDevto = publishFromDevto;
