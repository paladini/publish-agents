import { describe, expect, it } from 'vitest';
import {
  hasMinimumStoryBlocks,
  isStoryEditorUrl,
  mediumHeadingShortcut,
  storyContentScore,
} from '../src/lib/medium/editor-utils.js';
import { buildFixActionsFromExtract, hasCriticalFlags } from '../src/lib/medium/auto-fix.js';
import { classifyBlock, detectFlags } from '../src/lib/medium/extract-story.js';
import { SELECTORS } from '../src/lib/medium/selectors.js';
import { prepareContent, preprocessMarkdown, renderHtml } from '../src/lib/medium/markdown.js';

describe('editor utilities', () => {
  it('recognizes Medium story editor URLs but not the import page', () => {
    expect(isStoryEditorUrl('https://medium.com/p/abc123/edit')).toBe(true);
    expect(isStoryEditorUrl('https://medium.com/p/import')).toBe(false);
  });

  it('prefers a populated graf body over a generic contenteditable', () => {
    const bodyScore = storyContentScore(12, 10, 900);
    const emptyEditorScore = storyContentScore(1, 0, 0);

    expect(bodyScore).toBeGreaterThan(emptyEditorScore);
  });

  it('does not accept an incomplete imported body', () => {
    expect(hasMinimumStoryBlocks(2, 3)).toBe(false);
    expect(hasMinimumStoryBlocks(3, 3)).toBe(true);
  });

  it('only targets editable title elements', () => {
    expect(SELECTORS.titleInput).not.toContain('h1[data-default-text="Title"]');
    expect(SELECTORS.titleInput[0]).toBe('[data-testid="editorTitleParagraph"]');
  });

  it('accepts the post-import action as either a link or a button', () => {
    expect(SELECTORS.seeYourStory).toContain('a:has-text("See your story")');
    expect(SELECTORS.seeYourStory).toContain('button:has-text("See your story")');
  });

  it('uses the official Medium heading shortcuts', () => {
    expect(mediumHeadingShortcut(2, 'win32')).toBe('Control+Alt+Digit1');
    expect(mediumHeadingShortcut(3, 'darwin')).toBe('Meta+Alt+Digit2');
  });

  it('maps legacy Medium headers and subheaders to markdown levels', () => {
    expect(classifyBlock('graf graf--h3', 'h3')).toBe('heading2');
    expect(classifyBlock('graf graf--h4', 'h4')).toBe('heading3');
    expect(classifyBlock('graf graf--title', 'h3')).toBe('title');
  });

  it('treats imported empty structural blocks as critical', () => {
    const flags = detectFlags([
      { index: 0, type: 'title', text: 'Example' },
      // Medium keeps one empty paragraph right after the title: not a defect.
      { index: 1, type: 'paragraph', text: '' },
      { index: 2, type: 'paragraph', text: '' },
      { index: 3, type: 'heading3', text: '' },
      { index: 4, type: 'code', text: '' },
      { index: 5, type: 'quote', text: '' },
    ]);
    const extract = {
      title: 'Example',
      medium_url: 'https://medium.com/p/example/edit',
      wordCount: 1,
      codeBlockCount: 1,
      blocks: [],
      flags,
    };

    expect(flags.map((flag) => flag.code)).toEqual([
      'empty_paragraph',
      'empty_heading',
      'empty_code_block',
      'empty_quote',
    ]);
    expect(flags[0]?.blockIndex).toBe(2);
    expect(hasCriticalFlags(extract)).toBe(true);
    expect(buildFixActionsFromExtract(extract)).toContainEqual({ type: 'removeEmptyBlocks' });
  });

  it('does not merge adjacent code blocks automatically', () => {
    const actions = buildFixActionsFromExtract({
      title: 'Example',
      medium_url: 'https://medium.com/p/example/edit',
      wordCount: 4,
      codeBlockCount: 2,
      flags: [{ code: 'adjacent_code_blocks', blockIndex: 1, message: 'adjacent' }],
      blocks: [
        { index: 0, type: 'title', text: 'Example' },
        { index: 1, type: 'code', text: 'one' },
        { index: 2, type: 'code', text: 'two' },
      ],
    });

    expect(actions).not.toContainEqual({ type: 'mergeAdjacentCodeBlocks' });
  });

  it('normalizes escaped DEV.to fences without changing ordinary backslashes', () => {
    expect(preprocessMarkdown('echo \\`x\\`\n\\`\\`\\`bash\nnode app.js\n\\`\\`\\`', '')).toBe(
      'echo `x`\n```bash\nnode app.js\n```\n',
    );
    expect(preprocessMarkdown('C:\\tools\\bin', '')).toBe('C:\\tools\\bin\n');
  });

  it('renders escaped DEV.to fences as one real code block', () => {
    const { md, expected } = prepareContent('Example', '\\`\\`\\`bash\nnode app.js\n\n# still code\n\\`\\`\\`');
    const html = renderHtml(md);
    expect(html).toContain('<pre><code class="language-bash">');
    expect(html).toContain('# still code');
    expect(expected.codeCount).toBe(1);
  });
});
