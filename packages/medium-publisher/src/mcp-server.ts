#!/usr/bin/env node
/**
 * medium-publisher MCP server
 *
 * Exposes the medium-publisher CLI as an MCP tool server so Cursor, Claude
 * Code, Codex, and any other MCP-compatible client can publish to Medium
 * without leaving the AI session.
 *
 * Transport: stdio (default for local tools)
 *
 * Primary tool: medium_publish_from_devto — draft, publish or schedule a DEV.to
 * article with cover, clean formatting, SEO metadata and verification.
 *
 * No API key needed — authentication is handled once via `medium-publisher login`
 * which saves a Playwright storageState (cookies) to disk.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkSession } from './lib/medium/session.js';
import { importStory } from './lib/medium/import-story.js';
import { publishMarkdown } from './lib/medium/new-story.js';
import { extractStory } from './lib/medium/extract-story.js';
import { fixDraft, type FixAction } from './lib/medium/fix-draft.js';
import { openDraftStory } from './lib/medium/open-draft.js';
import { publishFromDevto } from './lib/medium/publish-from-devto.js';
import { listStories } from './lib/medium/list-stories.js';
import { compactReport, type PipelineOptions, type PublishMode } from './lib/medium/pipeline.js';
import type { StoryMetadata } from './lib/medium/story-metadata.js';
import { STORY_KINDS, type StoryKind } from './lib/medium/verify.js';

const SERVER_VERSION = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'),
).version as string;

// ---------------------------------------------------------------------------
// Minimal MCP stdio server (no extra deps — raw JSON-RPC over stdout/stdin)
// ---------------------------------------------------------------------------

type JsonRpcRequest = {
  jsonrpc: '2.0';
  id: string | number | null;
  method: string;
  params?: Record<string, unknown>;
};

type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

function send(obj: JsonRpcResponse): void {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function ok(id: JsonRpcRequest['id'], result: unknown): void {
  send({ jsonrpc: '2.0', id, result });
}

function err(id: JsonRpcRequest['id'], code: number, message: string, data?: unknown): void {
  send({ jsonrpc: '2.0', id, error: { code, message, data } });
}

// ---------------------------------------------------------------------------
// Tool definitions (MCP tools/list response)
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: 'medium_publish_from_devto',
    description:
      'Save as draft, publish or schedule a public DEV.to article on Medium (dev.to to medium, cross-post). ' +
      'Uploads the original cover with alt text, rebuilds the formatting from the source Markdown, fills SEO ' +
      'metadata and topics, and verifies the result on Medium. Default is a draft: use mode="publish" or ' +
      'schedule_at only when the user asked for it. Takes 1-5 minutes. If it fails or times out, call it again ' +
      'with the same devto_url: it resumes the same draft and never publishes twice. Returns ok, status, stage, ' +
      'medium_url, draft_url, scheduled_for, cover, warnings, report_path and error {code, message, retryable}.',
    inputSchema: {
      type: 'object',
      properties: {
        devto_url: {
          type: 'string',
          description:
            'Public DEV.to article URL, e.g. https://dev.to/author/my-post (must be live)',
        },
        mode: {
          type: 'string',
          enum: ['draft', 'publish', 'schedule'],
          description: 'draft (default) = save only; publish = go live now; schedule = needs schedule_at',
        },
        schedule_at: {
          type: 'string',
          description: 'Local date/time YYYY-MM-DDTHH:mm, at least 15 minutes ahead. Implies mode "schedule".',
        },
        timezone: {
          type: 'string',
          description: 'IANA timezone of schedule_at, e.g. America/Sao_Paulo. Default: config, then this machine.',
        },
        metadata: {
          type: 'object',
          description: 'Search preview and topics. Omitted fields come from the article.',
          properties: {
            previewTitle: { type: 'string', description: 'Up to 100 characters' },
            subtitle: { type: 'string', description: 'Up to 140 characters' },
            topics: { type: 'array', items: { type: 'string' }, description: 'Up to 5 Medium topics' },
          },
        },
        draft_url: {
          type: 'string',
          description: 'Resume this Medium draft. Usually unnecessary: known drafts are resumed automatically.',
        },
        force_new: {
          type: 'boolean',
          description: 'Start a second story even if this one was already published or scheduled. Default false.',
        },
        dry_run: { type: 'boolean', description: 'Validate offline without opening a browser. Default false.' },
        canonical_url: { type: 'string', description: 'Expected canonical link; defaults to the article canonical' },
        publish: { type: 'boolean', description: 'Deprecated alias for mode="publish"' },
      },
      required: ['devto_url'],
    },
  },
  {
    name: 'medium_session_check',
    description:
      'Check whether the saved Medium session (browser cookies) is still valid. ' +
      'If it returns ok=false, run `medium-publisher login` first.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'medium_import',
    description:
      'Cross-post an article to Medium by importing from a public URL (e.g. dev.to, TabNews). ' +
      'Medium fetches the HTML from the URL and creates a draft or publishes it. ' +
      'Use status="draft" for testing — the story will be saved but NOT published.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public URL of the article to import (must be publicly accessible)',
        },
        status: {
          type: 'string',
          enum: ['draft', 'published'],
          description: 'draft = save only (safe for testing); published = go live. Default: draft',
        },
        canonical_url: {
          type: 'string',
          description:
            'Override the canonical URL (defaults to the import URL). Use if the import URL is not the canonical source.',
        },
        dry_run: {
          type: 'boolean',
          description:
            'If true, navigate to import page and stop — never saves or publishes. ' +
            'Good for verifying session is alive. Default: false',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'medium_publish',
    description:
      'Create a Medium story from Markdown when there is no public URL to import: draft (default), publish now ' +
      'or schedule. Same formatting, cover, metadata and verification as medium_publish_from_devto, which is ' +
      'preferred for DEV.to articles because it also sets the canonical link.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Story title',
        },
        body: {
          type: 'string',
          description: 'Full article body in Markdown',
        },
        cover_image: { type: 'string', description: 'Cover image: public URL or local path (PNG, JPEG or GIF)' },
        mode: {
          type: 'string',
          enum: ['draft', 'publish', 'schedule'],
          description: 'draft (default) = save only; publish = go live now; schedule = needs schedule_at',
        },
        schedule_at: {
          type: 'string',
          description: 'Local date/time YYYY-MM-DDTHH:mm, at least 15 minutes ahead. Implies mode "schedule".',
        },
        timezone: {
          type: 'string',
          description: 'IANA timezone of schedule_at, e.g. America/Sao_Paulo. Default: config, then this machine.',
        },
        metadata: {
          type: 'object',
          description: 'Search preview and topics. Omitted fields come from the article.',
          properties: {
            previewTitle: { type: 'string', description: 'Up to 100 characters' },
            subtitle: { type: 'string', description: 'Up to 140 characters' },
            topics: { type: 'array', items: { type: 'string' }, description: 'Up to 5 Medium topics' },
          },
        },
        draft_url: {
          type: 'string',
          description: 'Resume this Medium draft. Usually unnecessary: known drafts are resumed automatically.',
        },
        force_new: {
          type: 'boolean',
          description: 'Start a second story even if this one was already published or scheduled. Default false.',
        },
        dry_run: { type: 'boolean', description: 'Validate offline without opening a browser. Default false.' },
        status: { type: 'string', enum: ['draft', 'published'], description: 'Deprecated alias for mode' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Up to 5 Medium topics for the publish dialog (optional)',
        },
        subtitle: {
          type: 'string',
          description:
            'SEO preview subtitle (~140 chars) for Google/Medium search. Truncated automatically.',
        },
        canonical_url: {
          type: 'string',
          description: 'Canonical URL if cross-posting from another platform (optional)',
        },
      },
      required: ['title', 'body'],
    },
  },
  {
    name: 'medium_list_stories',
    description:
      'List your Medium stories (read-only) with id, title, URL and schedule time. Use it to check the result ' +
      'when a publish or schedule could not be verified, before doing anything else.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: [...STORY_KINDS, 'all'], description: 'Default: all' },
        limit: { type: 'number', description: 'Maximum stories per status. Default 25' },
      },
      required: [],
    },
  },
  {
    name: 'medium_extract',
    description:
      'Extract a structured outline from a Medium draft/story URL. Returns title, blocks, ' +
      'and heuristic formatting flags (empty code blocks, split code blocks, raw markdown).',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Medium draft or story editor URL' },
      },
      required: ['url'],
    },
  },
  {
    name: 'medium_fix_draft',
    description:
      'Apply limited formatting fixes to a Medium draft in the editor, wait for autosave, ' +
      'and return updated extract. Actions: removeEmptyCodeBlocks, mergeAdjacentCodeBlocks, ' +
      'promoteDemoteHeading, replaceBlockText.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Medium draft URL' },
        actions: {
          type: 'array',
          description: 'Fix actions to apply in order',
          items: { type: 'object' },
        },
      },
      required: ['url', 'actions'],
    },
  },
  {
    name: 'medium_open_draft',
    description: 'Open a Medium draft in a headed browser, wait for save, return basic info.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Medium draft URL' },
      },
      required: ['url'],
    },
  },
];

// ---------------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------------

function toolResult(id: JsonRpcRequest['id'], value: { ok?: unknown }): void {
  ok(id, { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], isError: !value.ok });
}

function pipelineOptions(args: Record<string, unknown>): PipelineOptions {
  const text = (name: string) => (typeof args[name] === 'string' && args[name] ? (args[name] as string) : undefined);
  const mode = text('mode');
  if (mode && !['draft', 'publish', 'schedule'].includes(mode)) throw new Error(`Invalid mode "${mode}"`);
  const metadata = args.metadata as Partial<StoryMetadata> | undefined;
  if (metadata?.topics !== undefined && !Array.isArray(metadata.topics)) throw new Error('metadata.topics must be an array');
  return {
    mode: mode as PublishMode | undefined,
    scheduleAt: text('schedule_at'),
    timezone: text('timezone'),
    metadata,
    draftUrl: text('draft_url'),
    forceNew: args.force_new === true,
    dryRun: args.dry_run === true,
  };
}

/**
 * Report progress to clients that asked for it. The heartbeat keeps clients
 * that extend their timeout on progress from giving up during a long upload.
 */
async function withProgress<T>(
  params: Record<string, unknown>,
  run: (onProgress: PipelineOptions['onProgress']) => Promise<T>,
): Promise<T> {
  const progressToken = (params._meta as { progressToken?: string | number } | undefined)?.progressToken;
  if (progressToken === undefined) return run(undefined);
  let progress = 0;
  let current = 'starting';
  const notify = () =>
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress: ++progress, message: current } })}\n`,
    );
  const timer = setInterval(notify, 10_000);
  try {
    return await run((stage) => {
      if (stage === current) return;
      current = stage;
      notify();
    });
  } finally {
    clearInterval(timer);
  }
}

async function handleRequest(req: JsonRpcRequest): Promise<void> {
  const { id, method, params = {} } = req;

  // ── MCP lifecycle ────────────────────────────────────────────────────────
  if (method === 'initialize') {
    ok(id, {
      protocolVersion: '2024-11-05',
      serverInfo: { name: 'medium-publisher', version: SERVER_VERSION },
      capabilities: { tools: {} },
    });
    return;
  }

  if (method.startsWith('notifications/')) return; // notifications get no response

  if (method === 'ping') {
    ok(id, {});
    return;
  }

  // ── Tool discovery ────────────────────────────────────────────────────────
  if (method === 'tools/list') {
    ok(id, { tools: TOOLS });
    return;
  }

  // ── Tool execution ────────────────────────────────────────────────────────
  if (method === 'tools/call') {
    const toolName = params.name as string;
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    try {
      if (toolName === 'medium_publish_from_devto') {
        const devtoUrl = (args.devto_url ?? args.url) as string;
        if (!devtoUrl) {
          err(id, -32602, 'medium_publish_from_devto requires "devto_url"');
          return;
        }
        const report = await withProgress(params, (onProgress) =>
          publishFromDevto({
            ...pipelineOptions(args),
            devtoUrl,
            publish: args.publish === true,
            canonicalUrl: args.canonical_url as string | undefined,
            onProgress,
          }),
        );
        toolResult(id, compactReport(report));
        return;
      }

      if (toolName === 'medium_list_stories') {
        toolResult(id, await listStories({
          status: args.status as StoryKind | 'all' | undefined,
          limit: args.limit as number | undefined,
        }));
        return;
      }

      if (toolName === 'medium_session_check') {
        const result = await checkSession();
        ok(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: !result.ok,
        });
        return;
      }

      if (toolName === 'medium_import') {
        const url = args.url as string;
        if (!url) {
          err(id, -32602, 'medium_import requires "url"');
          return;
        }
        const publish = (args.status as string) === 'published';
        const result = await importStory({
          url,
          canonical: args.canonical_url as string | undefined,
          publish,
          dryRun: (args.dry_run as boolean | undefined) ?? false,
        });
        ok(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: !result.ok,
        });
        return;
      }

      if (toolName === 'medium_publish') {
        const title = args.title as string;
        const body = args.body as string;
        if (!title || !body) {
          err(id, -32602, 'medium_publish requires "title" and "body"');
          return;
        }
        const report = await withProgress(params, (onProgress) =>
          publishMarkdown({
            ...pipelineOptions(args),
            title,
            body,
            tags: args.tags as string[] | undefined,
            subtitle: args.subtitle as string | undefined,
            cover: args.cover_image as string | undefined,
            canonical: args.canonical_url as string | undefined,
            publish: args.status === 'published',
            onProgress,
          }),
        );
        toolResult(id, compactReport(report));
        return;
      }

      if (toolName === 'medium_extract') {
        const url = args.url as string;
        if (!url) {
          err(id, -32602, 'medium_extract requires "url"');
          return;
        }
        const result = await extractStory({ url });
        ok(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: !result.ok,
        });
        return;
      }

      if (toolName === 'medium_fix_draft') {
        const url = args.url as string;
        const actions = args.actions as FixAction[] | undefined;
        if (!url || !actions?.length) {
          err(id, -32602, 'medium_fix_draft requires "url" and non-empty "actions"');
          return;
        }
        const result = await fixDraft({ url, actions });
        ok(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: !result.ok,
        });
        return;
      }

      if (toolName === 'medium_open_draft') {
        const url = args.url as string;
        if (!url) {
          err(id, -32602, 'medium_open_draft requires "url"');
          return;
        }
        const result = await openDraftStory({ url });
        ok(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: !result.ok,
        });
        return;
      }

      err(id, -32601, `Unknown tool: ${toolName}`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      ok(id, {
        content: [{ type: 'text', text: `Error: ${message}` }],
        isError: true,
      });
    }
    return;
  }

  err(id, -32601, `Method not found: ${method}`);
}

// ---------------------------------------------------------------------------
// Stdio transport — read newline-delimited JSON from stdin
// ---------------------------------------------------------------------------

let buffer = '';

process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk: string) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    await handleRequest(req);
  }
});

process.stdin.on('end', () => process.exit(0));
process.stderr.write(`[medium-publisher MCP] ready v${SERVER_VERSION}\n`);
