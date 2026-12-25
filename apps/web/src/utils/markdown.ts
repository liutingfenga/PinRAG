import DOMPurify from 'dompurify';
import { marked } from 'marked';

/**
 * Safely renders untrusted Markdown (documents, LLM output, plugin output)
 * by sanitizing all generated HTML and disabling inline scripts/handlers (§3.2).
 */
export function renderSafeMarkdown(raw: string): string {
  const html = marked.parse(raw, { async: false, breaks: true, gfm: true }) as string;
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'style'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover'],
  });
}
