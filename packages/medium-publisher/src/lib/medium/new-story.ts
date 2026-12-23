import { runPipeline, type PipelineOptions, type PublishReport } from './pipeline.js';
import { normTitle } from './text.js';

export type PublishMarkdownOptions = PipelineOptions & {
  title: string;
  body: string;
  tags?: string[];
  /** SEO subtitle for search previews, up to 140 characters */
  subtitle?: string;
  /** Cover image: public URL or local file (PNG, JPEG or GIF) */
  cover?: string;
  canonical?: string;
  /** Alias for mode "publish". */
  publish?: boolean;
};

/** Create a Medium story from local Markdown, with the same engine and guarantees as DEV.to. */
export async function publishMarkdown(options: PublishMarkdownOptions): Promise<PublishReport> {
  const { title, body, tags, subtitle, cover, canonical, publish, ...pipeline } = options;
  if (publish && !pipeline.mode && !pipeline.scheduleAt) pipeline.mode = 'publish';
  const report = await runPipeline(
    async () => ({ key: `markdown:${normTitle(title)}`, title, markdown: body, description: subtitle, tags, cover }),
    { ...pipeline, metadata: { subtitle, ...pipeline.metadata } },
  );
  if (canonical) {
    report.warnings.push(`canonical_url was not applied: set ${canonical} in the story settings on Medium, or publish from DEV.to`);
  }
  return report;
}
