import { describe, expect, it } from 'vitest';
import { parseDevtoTags } from '../src/lib/medium/story-metadata.js';
import { parseSourceBlocks, reviewSourceAgainstExtract } from '../src/lib/medium/source-review.js';

describe('parseDevtoTags', () => {
  it('parses comma-separated tags and caps at five', () => {
    expect(parseDevtoTags('git, python, tutorial, i18n, devops, extra')).toEqual([
      'git',
      'python',
      'tutorial',
      'i18n',
      'devops',
    ]);
  });
});

describe('source formatting review', () => {
  it('parses headings, code, lists, and paragraphs from source markdown', () => {
    const blocks = parseSourceBlocks('Intro.\n\n## Setup\n\n```ts\nconst x = 1;\n```\n\n- one\n- two');
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'heading2', 'code', 'list']);
  });

  it('ignores DEV.to front matter before reviewing the story body', () => {
    const blocks = parseSourceBlocks('---\ntitle: Example\ntags: test\n---\n\nIntro.');
    expect(blocks).toEqual([{ type: 'paragraph', text: 'Intro.' }]);
  });

  it('creates a safe code replacement when Medium changed imported code', () => {
    const review = reviewSourceAgainstExtract('```ts\nconst x = 1;\n```', {
      title: 'Example',
      medium_url: 'https://medium.com/p/example/edit',
      wordCount: 3,
      codeBlockCount: 1,
      flags: [],
      blocks: [
        { index: 0, type: 'title', text: 'Example' },
        { index: 1, type: 'code', text: 'const x=1;' },
      ],
    });

    expect(review.critical).toBe(true);
    expect(review.actions).toContainEqual({ type: 'replaceBlockText', blockIndex: 1, text: 'const x = 1;' });
  });

  it('repairs a matching heading with the wrong Medium level', () => {
    const review = reviewSourceAgainstExtract('## Setup', {
      title: 'Example',
      medium_url: 'https://medium.com/p/example/edit',
      wordCount: 1,
      codeBlockCount: 0,
      flags: [],
      blocks: [
        { index: 0, type: 'title', text: 'Example' },
        { index: 1, type: 'heading3', text: 'Setup' },
      ],
    });

    expect(review.actions).toContainEqual({
      type: 'promoteDemoteHeading',
      blockIndex: 1,
      level: 2,
    });
  });

  it('does not generate positional fixes when block counts differ', () => {
    const review = reviewSourceAgainstExtract('## Setup\n\nParagraph.', {
      title: 'Example',
      medium_url: 'https://medium.com/p/example/edit',
      wordCount: 1,
      codeBlockCount: 0,
      flags: [],
      blocks: [
        { index: 0, type: 'title', text: 'Example' },
        { index: 1, type: 'paragraph', text: 'Paragraph.' },
      ],
    });

    expect(review.critical).toBe(true);
    expect(review.actions).toEqual([]);
  });

  it('repairs only uniquely matched headings when block counts differ', () => {
    const review = reviewSourceAgainstExtract('Intro.\n\n## Setup\n\nMissing paragraph.', {
      title: 'Example',
      medium_url: 'https://medium.com/p/example/edit',
      wordCount: 2,
      codeBlockCount: 0,
      flags: [],
      blocks: [
        { index: 0, type: 'title', text: 'Example' },
        { index: 1, type: 'paragraph', text: 'Intro.' },
        { index: 2, type: 'heading3', text: 'Setup' },
      ],
    });

    expect(review.actions).toEqual([
      { type: 'promoteDemoteHeading', blockIndex: 2, level: 2 },
    ]);
  });
});
