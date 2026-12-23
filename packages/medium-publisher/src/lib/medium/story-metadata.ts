import { cleanOneLine, truncateWords } from './text.js';

export function parseDevtoTags(tagList: string | string[] | undefined): string[] {
  if (!tagList) return [];
  const raw = Array.isArray(tagList) ? tagList : tagList.split(',');
  return raw
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 5);
}

export const MAX_PREVIEW_TITLE = 100;
export const MAX_SUBTITLE = 140;
export const MAX_TOPICS = 5;

export type StoryMetadata = { previewTitle: string; subtitle: string; topics: string[] };

/** Only tags whose Medium topic is not just the capitalized tag. */
const TOPIC_ALIASES: Record<string, string> = {
  ai: 'AI', artificialintelligence: 'Artificial Intelligence', machinelearning: 'Machine Learning',
  typescript: 'TypeScript', javascript: 'JavaScript', rails: 'Ruby on Rails', node: 'Node.js',
  opensource: 'Open Source', devtools: 'Developer Tools', devops: 'DevOps', mcp: 'MCP', github: 'GitHub',
  webdev: 'Web Development', api: 'API', seo: 'SEO', sql: 'SQL', webscraping: 'Web Scraping',
  data: 'Data Science', nlp: 'Natural Language Processing', llm: 'Large Language Models', golang: 'Go',
  go: 'Go', cpp: 'C++', csharp: 'C#', cloud: 'Cloud Computing', aws: 'AWS', gcp: 'Google Cloud',
  githubactions: 'GitHub Actions', ci: 'Continuous Integration', cd: 'Continuous Delivery',
  a11y: 'Accessibility', career: 'Career Advice', selfhosted: 'Self Hosted', css: 'CSS', html: 'HTML', php: 'PHP',
};

export function topicFromTag(tag: string): string {
  const key = tag.trim().toLowerCase();
  return TOPIC_ALIASES[key] ?? (key.length <= 2 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1));
}

/** Merge caller metadata over article-derived defaults, enforcing Medium limits. */
export function resolveMetadata(
  input: Partial<StoryMetadata>,
  article: { title: string; description?: string; tags?: string[] },
  warnings: string[] = [],
): StoryMetadata {
  const limit = (name: string, supplied: unknown, fallback: string, max: number, minCut: number) => {
    const own = cleanOneLine(supplied, 1000);
    if (own.length > max) warnings.push(`${name} reduced to ${max} characters`);
    return truncateWords(own || cleanOneLine(fallback, 1000), max, minCut);
  };
  const unique = (topics: string[]) => {
    const byName = new Map<string, string>();
    for (const raw of topics) {
      const topic = cleanOneLine(raw, 60);
      if (topic && !byName.has(topic.toLowerCase())) byName.set(topic.toLowerCase(), topic);
    }
    return [...byName.values()];
  };
  const supplied = unique(input.topics ?? []);
  if (supplied.length > MAX_TOPICS) warnings.push(`only the first ${MAX_TOPICS} topics are used`);
  const topics = supplied.length ? supplied : unique((article.tags ?? []).map(topicFromTag));
  return {
    previewTitle: limit('previewTitle', input.previewTitle, article.title, MAX_PREVIEW_TITLE, 60),
    subtitle: limit('subtitle', input.subtitle, article.description ?? '', MAX_SUBTITLE, 80),
    topics: topics.slice(0, MAX_TOPICS),
  };
}
