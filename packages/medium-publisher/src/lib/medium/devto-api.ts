import { parseDevtoTags } from './story-metadata.js';

const DEVTO_URL = /^https?:\/\/(?:www\.)?dev\.to\/([^/]+)\/([^/?#]+)/i;

export type DevtoArticle = {
  title: string;
  description: string;
  body_markdown: string;
  body_html: string;
  url: string;
  canonical_url: string;
  tags: string[];
  cover_image: string | null;
  social_image: string | null;
};

export function heroImageUrl(article: Pick<DevtoArticle, 'cover_image' | 'social_image'>): string | null {
  return article.cover_image || article.social_image || null;
}

export function parseDevtoUrl(url: string): { username: string; slug: string } | null {
  const match = url.match(DEVTO_URL);
  if (!match?.[1] || !match[2]) return null;
  return { username: match[1], slug: match[2] };
}

export async function fetchDevtoArticle(devtoUrl: string): Promise<DevtoArticle> {
  const parsed = parseDevtoUrl(devtoUrl);
  if (!parsed) {
    throw new Error(`Invalid DEV.to URL: ${devtoUrl}`);
  }

  const apiUrl = `https://dev.to/api/articles/${encodeURIComponent(parsed.username)}/${encodeURIComponent(parsed.slug)}`;
  const res = await fetch(apiUrl, {
    signal: AbortSignal.timeout(30_000),
    headers: { Accept: 'application/json', 'User-Agent': 'medium-publisher/1.0' },
  });

  if (!res.ok) {
    throw new Error(`DEV.to API returned ${res.status} for ${parsed.username}/${parsed.slug}`);
  }

  const data = (await res.json()) as {
    title?: string;
    description?: string;
    body_markdown?: string;
    body_html?: string;
    url?: string;
    canonical_url?: string;
    tag_list?: string | string[];
    cover_image?: string | null;
    social_image?: string | null;
  };

  if (!data.body_markdown) {
    throw new Error('DEV.to article has no body_markdown — is it published?');
  }

  return {
    title: data.title ?? '',
    description: data.description ?? '',
    body_markdown: data.body_markdown,
    body_html: data.body_html ?? '',
    url: data.url ?? devtoUrl,
    canonical_url: data.canonical_url ?? data.url ?? devtoUrl,
    tags: parseDevtoTags(data.tag_list),
    cover_image: data.cover_image ?? null,
    social_image: data.social_image ?? null,
  };
}
