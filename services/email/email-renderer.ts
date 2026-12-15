/**
 * RM DIALER — CENTRALIZED PRODUCTION EMAIL RENDERING ENGINE
 *
 * Single authoritative rendering pipeline for ALL outgoing emails across RM Dialer:
 * - Parses Markdown via `marked` (CommonMark + GFM) into email-client-safe inline-styled HTML
 *   (compatible with Gmail, Outlook desktop/web, and Apple Mail).
 * - Sanitizes all HTML via `sanitize-html` strict allowlist (blocks <script>, event handlers,
 *   javascript:/data:/vbscript: URIs, iframes, and unsafe markup).
 * - Generates a clean, formatted plain-text alternative via Markdown AST walking
 *   (preserves paragraphs, lists, readable URLs, exact wording; zero HTML tags; zero raw Markdown).
 * - Wraps HTML in a complete UTF-8, responsive HTML email document with consistent typography.
 * - Preserves the centralized RM Group corporate signature & verbatim legal disclaimer strictly ONCE.
 * - Never silently falls back to sending raw Markdown if rendering fails (throws EmailRenderError).
 */

import { Marked, type Tokens } from 'marked';
import sanitizeHtml from 'sanitize-html';
import {
  applyCorporateSignature,
  DEFAULT_CORPORATE_SIGNATURE_CONFIG,
  hasCorporateSignatureHtml,
  type CorporateSignatureConfig,
} from './corporate-signature-renderer';

export class EmailRenderError extends Error {
  readonly code: string;

  constructor(message: string, code: string = 'EMAIL_RENDER_FAILED') {
    super(message);
    this.name = 'EmailRenderError';
    this.code = code;
  }
}

const ALLOWED_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

export function validateEmailUrl(rawUrl: string): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  // Block control chars / whitespace smuggling in scheme
  const normalized = trimmed.replace(/[\u0000-\u001F\u007F]+/g, '');
  try {
    const parsed = new URL(normalized);
    if (!ALLOWED_URL_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

export function escapeHtmlText(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escapes raw HTML tags in dynamic lead/recipient values before template interpolation
 * while preserving ordinary text, apostrophes, ampersands, and Unicode characters.
 */
export function escapeDynamicTemplateValue(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Shared sanitize-html allowlist tuned for Gmail, Outlook, and Apple Mail while preserving
 * our RM Group corporate signature table & inline styles.
 */
const EMAIL_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'html',
    'head',
    'meta',
    'title',
    'body',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'td',
    'th',
    'div',
    'span',
    'p',
    'br',
    'hr',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'del',
    'ul',
    'ol',
    'li',
    'a',
    'img',
    'h1',
    'h2',
    'h3',
    'h4',
    'blockquote',
    'code',
    'pre',
  ],
  allowedAttributes: {
    html: ['lang', 'xmlns'],
    meta: ['charset', 'http-equiv', 'content', 'name'],
    body: ['style'],
    table: ['role', 'cellpadding', 'cellspacing', 'border', 'width', 'align', 'style', 'data-rm-corporate-signature', 'data-rm-email-shell'],
    td: ['style', 'width', 'align', 'valign', 'colspan', 'rowspan', 'data-rm-email-body'],
    th: ['style', 'width', 'align', 'valign', 'colspan', 'rowspan'],
    tr: ['style'],
    div: ['style', 'data-rm-corporate-signature'],
    span: ['style'],
    p: ['style'],
    h1: ['style'],
    h2: ['style'],
    h3: ['style'],
    h4: ['style'],
    ul: ['style'],
    ol: ['style', 'start'],
    li: ['style'],
    blockquote: ['style'],
    hr: ['style'],
    code: ['style'],
    pre: ['style'],
    strong: ['style'],
    em: ['style'],
    a: ['href', 'title', 'target', 'rel', 'style'],
    img: ['src', 'alt', 'width', 'height', 'style'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: {
    img: ['https', 'http'],
    a: ['http', 'https', 'mailto', 'tel'],
  },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  transformTags: {
    a: (tagName, attribs) => {
      const safeHref = validateEmailUrl(attribs.href || '');
      if (!safeHref) {
        return { tagName: 'span', attribs: {} };
      }
      return {
        tagName,
        attribs: {
          ...attribs,
          href: safeHref,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
      };
    },
    img: (tagName, attribs) => {
      const safeSrc = validateEmailUrl(attribs.src || '');
      if (!safeSrc || (!safeSrc.startsWith('https://') && !safeSrc.startsWith('http://'))) {
        return { tagName: 'span', attribs: {} };
      }
      return {
        tagName,
        attribs: {
          ...attribs,
          src: safeSrc,
        },
      };
    },
  },
};

export function sanitizeEmailHtml(html: string): string {
  return sanitizeHtml(String(html || ''), EMAIL_SANITIZE_OPTIONS);
}

/**
 * Builds a dedicated Marked instance configured for email-client-safe inline HTML output.
 */
function createEmailMarkedInstance(): Marked {
  const instance = new Marked({
    gfm: true,
    breaks: true,
    pedantic: false,
  });

  const renderer = {
    heading(this: any, token: Tokens.Heading): string {
      const depth = Math.min(Math.max(token.depth, 1), 4);
      const sizes: Record<number, string> = { 1: '20px', 2: '17px', 3: '15px', 4: '14px' };
      const inner = this.parser.parseInline(token.tokens);
      return `<h${depth} style="margin:0 0 12px 0;font-family:Arial,Helvetica,sans-serif;font-size:${sizes[depth]};font-weight:700;line-height:1.35;color:#111827;">${inner}</h${depth}>\n`;
    },
    paragraph(this: any, token: Tokens.Paragraph): string {
      const inner = this.parser.parseInline(token.tokens);
      return `<p style="margin:0 0 14px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;">${inner}</p>\n`;
    },
    strong(this: any, token: Tokens.Strong): string {
      const inner = this.parser.parseInline(token.tokens);
      return `<strong>${inner}</strong>`;
    },
    em(this: any, token: Tokens.Em): string {
      const inner = this.parser.parseInline(token.tokens);
      return `<em>${inner}</em>`;
    },
    list(this: any, token: Tokens.List): string {
      const tag = token.ordered ? 'ol' : 'ul';
      const startAttr = token.ordered && token.start && token.start !== 1 ? ` start="${Number(token.start)}"` : '';
      let body = '';
      for (const item of token.items) {
        body += this.listitem(item);
      }
      return `<${tag}${startAttr} style="margin:0 0 14px 0;padding:0 0 0 22px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;">\n${body}</${tag}>\n`;
    },
    listitem(this: any, token: Tokens.ListItem): string {
      // Parse inline or nested block tokens cleanly without awkward double <p> margins inside list items
      const rendered = token.tokens
        .map((child: any) => {
          if (child.type === 'text' && Array.isArray(child.tokens)) {
            return this.parser.parseInline(child.tokens);
          }
          if (child.type === 'paragraph' && Array.isArray(child.tokens)) {
            return this.parser.parseInline(child.tokens);
          }
          return this.parser.parse([child]);
        })
        .join('');
      return `<li style="margin:0 0 6px 0;line-height:1.6;color:#1f2937;">${rendered}</li>\n`;
    },
    link(this: any, token: Tokens.Link): string {
      const text = this.parser.parseInline(token.tokens);
      const safeHref = validateEmailUrl(token.href || '');
      if (!safeHref) {
        return text;
      }
      const titleAttr = token.title ? ` title="${escapeHtmlText(token.title)}"` : '';
      return `<a href="${escapeHtmlText(safeHref)}"${titleAttr} target="_blank" rel="noopener noreferrer" style="color:#1b4332;text-decoration:underline;">${text}</a>`;
    },
    blockquote(this: any, token: Tokens.Blockquote): string {
      const inner = this.parser.parse(token.tokens);
      return `<blockquote style="margin:0 0 14px 0;padding:8px 14px;border-left:3px solid #2d6a4f;background-color:#f8fafc;color:#334155;">${inner}</blockquote>\n`;
    },
    codespan(token: Tokens.Codespan): string {
      return `<code style="font-family:Consolas,Menlo,Monaco,monospace;font-size:13px;background-color:#f1f5f9;padding:1px 4px;border-radius:3px;">${escapeHtmlText(token.text)}</code>`;
    },
    code(token: Tokens.Code): string {
      return `<pre style="margin:0 0 14px 0;padding:12px;background-color:#f1f5f9;border:1px solid #e2e8f0;border-radius:4px;font-family:Consolas,Menlo,Monaco,monospace;font-size:13px;line-height:1.5;overflow-x:auto;"><code>${escapeHtmlText(token.text)}</code></pre>\n`;
    },
    hr(): string {
      return `<hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;" />\n`;
    },
    br(): string {
      return '<br />';
    },
    // Never pass raw untrusted HTML straight through Markdown unescaped; sanitize-html strips unsafe tags too
    html(token: Tokens.HTML | Tokens.Tag): string {
      return sanitizeEmailHtml(token.text);
    },
  };

  instance.use({ renderer });
  return instance;
}

const emailMarked = createEmailMarkedInstance();

/**
 * Converts Markdown content to sanitized, email-client-compatible inline HTML fragment.
 * Throws EmailRenderError if parsing fails (never silently returns raw Markdown).
 */
export function markdownToEmailHtmlFragment(markdown: string): string {
  const input = String(markdown ?? '').replace(/\r\n/g, '\n').trim();
  if (!input) {
    throw new EmailRenderError('Cannot render empty email content.', 'EMPTY_EMAIL_BODY');
  }

  let parsedHtml: string;
  try {
    const out = emailMarked.parse(input, { async: false });
    if (typeof out !== 'string') {
      throw new Error('Markdown parser did not return synchronous HTML string.');
    }
    parsedHtml = out;
  } catch (err) {
    throw new EmailRenderError(
      `Markdown-to-HTML conversion failed: ${err instanceof Error ? err.message : String(err)}`,
      'MARKDOWN_PARSE_ERROR'
    );
  }

  const sanitized = sanitizeEmailHtml(parsedHtml).trim();
  if (!sanitized) {
    throw new EmailRenderError('Sanitized email HTML output is empty.', 'EMPTY_SANITIZED_HTML');
  }
  return sanitized;
}

/**
 * Walks Marked inline AST tokens to emit clean plain text with zero Markdown syntax and readable links.
 */
function renderInlineTokensToPlainText(tokens?: any[]): string {
  if (!Array.isArray(tokens)) return '';
  let out = '';
  for (const tok of tokens) {
    if (!tok) continue;
    switch (tok.type) {
      case 'text':
        out += Array.isArray(tok.tokens) ? renderInlineTokensToPlainText(tok.tokens) : String(tok.text ?? '');
        break;
      case 'escape':
        out += String(tok.text ?? '');
        break;
      case 'strong':
      case 'em':
      case 'del':
        out += renderInlineTokensToPlainText(tok.tokens);
        break;
      case 'codespan':
        out += String(tok.text ?? '');
        break;
      case 'br':
        out += '\n';
        break;
      case 'link': {
        const label = renderInlineTokensToPlainText(tok.tokens).trim();
        const safeHref = validateEmailUrl(tok.href || '');
        if (!safeHref) {
          out += label;
        } else if (!label || label.toLowerCase() === safeHref.toLowerCase() || safeHref === `mailto:${label}`) {
          out += label || safeHref;
        } else {
          out += `${label} (${safeHref})`;
        }
        break;
      }
      case 'image':
        out += tok.text ? String(tok.text) : '';
        break;
      case 'html': {
        // Strip HTML tags cleanly from inline HTML snippets
        const stripped = sanitizeHtml(String(tok.text || ''), { allowedTags: [], allowedAttributes: {} });
        out += stripped;
        break;
      }
      default:
        if (Array.isArray(tok.tokens)) {
          out += renderInlineTokensToPlainText(tok.tokens);
        } else if (typeof tok.text === 'string') {
          out += tok.text;
        }
        break;
    }
  }
  return out;
}

/**
 * Walks Marked block AST tokens to produce a clean, readable plain-text email alternative.
 */
function renderBlockTokensToPlainText(tokens: any[], indent: string = ''): string {
  const blocks: string[] = [];
  for (const tok of tokens) {
    if (!tok || tok.type === 'space') continue;
    switch (tok.type) {
      case 'heading':
      case 'paragraph': {
        const txt = renderInlineTokensToPlainText(tok.tokens).trim();
        if (txt) blocks.push(indent ? txt.split('\n').map((l) => `${indent}${l}`).join('\n') : txt);
        break;
      }
      case 'list': {
        const lines: string[] = [];
        let num = Number(tok.start || 1);
        for (const item of tok.items || []) {
          const prefix = tok.ordered ? `${num++}. ` : '- ';
          const itemParts: string[] = [];
          const nestedBlocks: string[] = [];
          for (const child of item.tokens || []) {
            if (child.type === 'list') {
              nestedBlocks.push(renderBlockTokensToPlainText([child], `${indent}  `));
            } else if (child.type === 'text' || child.type === 'paragraph') {
              const t = Array.isArray(child.tokens)
                ? renderInlineTokensToPlainText(child.tokens)
                : String(child.text ?? '');
              if (t.trim()) itemParts.push(t.trim());
            } else {
              const t = renderBlockTokensToPlainText([child], `${indent}  `);
              if (t.trim()) itemParts.push(t.trim());
            }
          }
          lines.push(`${indent}${prefix}${itemParts.join(' ')}`);
          for (const nb of nestedBlocks) {
            if (nb) lines.push(nb);
          }
        }
        if (lines.length > 0) blocks.push(lines.join('\n'));
        break;
      }
      case 'blockquote': {
        const inner = renderBlockTokensToPlainText(tok.tokens || [], `${indent}> `);
        if (inner) blocks.push(inner);
        break;
      }
      case 'code':
        blocks.push(String(tok.text ?? ''));
        break;
      case 'hr':
        blocks.push('---');
        break;
      case 'html': {
        const stripped = htmlToCleanPlainText(String(tok.text || ''));
        if (stripped) blocks.push(stripped);
        break;
      }
      default: {
        const t = Array.isArray(tok.tokens)
          ? renderInlineTokensToPlainText(tok.tokens).trim()
          : typeof tok.text === 'string'
            ? tok.text.trim()
            : '';
        if (t) blocks.push(`${indent}${t}`);
        break;
      }
    }
  }
  return blocks.join('\n\n');
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–');
}

/**
 * Converts Markdown source into clean plain text with zero Markdown syntax, preserving
 * paragraphs, line breaks, lists, and readable hyperlinks.
 */
export function markdownToPlainText(markdown: string): string {
  const input = String(markdown ?? '').replace(/\r\n/g, '\n').trim();
  if (!input) return '';
  try {
    const tokens = emailMarked.lexer(input);
    const rendered = renderBlockTokensToPlainText(tokens);
    return decodeBasicHtmlEntities(rendered).replace(/\n{3,}/g, '\n\n').trim();
  } catch (err) {
    throw new EmailRenderError(
      `Markdown-to-plain-text conversion failed: ${err instanceof Error ? err.message : String(err)}`,
      'PLAIN_TEXT_RENDER_ERROR'
    );
  }
}

/**
 * Converts an HTML string into a clean plain-text representation preserving lists, links, and paragraphs.
 */
export function htmlToCleanPlainText(html: string): string {
  let working = String(html || '');
  // Convert anchors to readable "label (href)" before stripping tags
  working = working.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inner: string) => {
    const cleanLabel = sanitizeHtml(inner, { allowedTags: [], allowedAttributes: {} }).trim();
    const safeHref = validateEmailUrl(href);
    if (!safeHref) return cleanLabel;
    if (!cleanLabel || cleanLabel.toLowerCase() === safeHref.toLowerCase() || safeHref === `mailto:${cleanLabel}`) {
      return cleanLabel || safeHref;
    }
    return `${cleanLabel} (${safeHref})`;
  });
  // Preserve structural breaks
  working = working
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|blockquote)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/(ul|ol)>/gi, '\n');

  const stripped = sanitizeHtml(working, { allowedTags: [], allowedAttributes: {} });
  return decodeBasicHtmlEntities(stripped)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Detects leaked raw Markdown tokens (bold `**...**`, italic `*...*` around words, or `[label](url)` links)
 * so we can verify zero raw Markdown reaches recipients.
 */
export function detectRawMarkdownSyntax(content: string): string[] {
  const str = String(content || '');
  const found: string[] = [];
  if (/\*\*[^*\n]+\*\*/.test(str)) found.push('bold (**...**)');
  if (/__[^_\n]+__/.test(str)) found.push('bold (__...__)');
  if (/\[[^\]\n]+\]\((https?:\/\/|mailto:|tel:)[^)\s]+\)/i.test(str)) found.push('markdown link ([text](url))');
  if (/(^|[\s(])\*[^*\s][^*\n]*[^*\s]\*(?=[\s.,;:!?)]|$)/m.test(str)) found.push('italic (*...*)');
  return found;
}

/**
 * Wraps email body HTML in a full, UTF-8, mobile-friendly HTML email document
 * compatible with Gmail, Outlook (Windows/Mac/Web), and Apple Mail.
 */
export function wrapEmailHtmlDocument(bodyHtml: string, subject?: string): string {
  const trimmed = String(bodyHtml || '').trim();
  if (/^<!DOCTYPE\s+html/i.test(trimmed)) {
    return trimmed;
  }
  const safeTitle = escapeHtmlText(subject || 'RM Group');
  return [
    '<!DOCTYPE html>',
    '<html lang="en" xmlns="http://www.w3.org/1999/xhtml">',
    '<head>',
    '<meta charset="UTF-8" />',
    '<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '<meta name="x-apple-disable-message-reformatting" />',
    `<title>${safeTitle}</title>`,
    '</head>',
    '<body style="margin:0;padding:0;background-color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">',
    '<table role="presentation" data-rm-email-shell="true" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:#ffffff;width:100%;border-collapse:collapse;">',
    '<tr>',
    '<td align="left" style="padding:16px 20px;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:640px;width:100%;border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;">',
    '<tr>',
    '<td data-rm-email-body="true" style="padding:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;">',
    trimmed,
    '</td>',
    '</tr>',
    '</table>',
    '</td>',
    '</tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('\n');
}

export interface RenderOutgoingEmailInput {
  subject?: string;
  /** Primary Markdown or plain-text body (preferred source of truth when available) */
  markdownOrText?: string | null;
  /** Optional pre-rendered HTML body (sanitized; re-parsed from markdownOrText if raw Markdown leaked into it) */
  html?: string | null;
  /** Optional legacy sender sign-off name appended only if not already present */
  senderName?: string | null;
  /** Optional unsubscribe URL appended cleanly beneath the corporate signature */
  unsubscribeUrl?: string | null;
  /** Corporate signature config (defaults to official RM Group signature enabled) */
  corporateSignature?: CorporateSignatureConfig | null;
  /** Public app URL for resolving the official banner image */
  appUrl?: string | null;
  /** Wrap in full <!DOCTYPE html> email document (default: true) */
  wrapDocument?: boolean;
}

export interface RenderedOutgoingEmail {
  html: string;
  text: string;
  signatureApplied: boolean;
}

/**
 * Authoritative centralized outgoing email renderer used by ALL sending pathways.
 * Guarantees:
 * - Proper Markdown -> inline-styled HTML conversion (bold, italic, ul/ol lists, links, paragraphs, line breaks)
 * - Strict HTML sanitization (no scripts, unsafe URLs, or malformed markup)
 * - Clean plain-text alternative (zero HTML tags, zero raw Markdown symbols)
 * - Official RM Group corporate signature & verbatim legal disclaimer applied strictly ONCE
 * - Complete UTF-8 responsive HTML email document ready for Gmail, Outlook, and Apple Mail
 * - Throws EmailRenderError if rendering fails or raw Markdown leaks (never silently sends raw Markdown)
 */
export function renderOutgoingEmail(input: RenderOutgoingEmailInput): RenderedOutgoingEmail {
  const rawSource = String(input.markdownOrText ?? '').replace(/\r\n/g, '\n').trim();
  const rawHtml = String(input.html ?? '').trim();

  if (!rawSource && !rawHtml) {
    throw new EmailRenderError('Email must include text or HTML content.', 'EMPTY_EMAIL_CONTENT');
  }

  let bodyHtmlFragment: string;
  let bodyPlainText: string;

  // Determine whether caller already appended the corporate signature or passed an already-rendered full HTML email
  const htmlAlreadySigned = Boolean(rawHtml && hasCorporateSignatureHtml(rawHtml));
  const htmlHasRawMarkdown = Boolean(rawHtml && detectRawMarkdownSyntax(htmlToCleanPlainText(rawHtml)).length > 0);

  if (rawSource && (!rawHtml || htmlHasRawMarkdown)) {
    // Convert Markdown source cleanly to BOTH inline-styled HTML and clean plain text!
    bodyHtmlFragment = markdownToEmailHtmlFragment(rawSource);
    bodyPlainText = markdownToPlainText(rawSource);
  } else if (rawHtml) {
    // Extract inner body if already wrapped in our email shell to keep rendering 100% idempotent
    const shellBodyMatch = rawHtml.match(/<td[^>]*data-rm-email-body="true"[^>]*>([\s\S]*?)<\/td>\s*<\/tr>\s*<\/table>\s*<\/td>\s*<\/tr>\s*<\/table>/i);
    const bodyTagMatch = !shellBodyMatch ? rawHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i) : null;
    const extractedInner = shellBodyMatch ? shellBodyMatch[1] : bodyTagMatch ? bodyTagMatch[1] : rawHtml;
    bodyHtmlFragment = sanitizeEmailHtml(extractedInner).trim();
    if (!bodyHtmlFragment) {
      throw new EmailRenderError('Sanitized HTML email body is empty.', 'EMPTY_SANITIZED_HTML');
    }
    bodyPlainText = rawSource ? markdownToPlainText(rawSource) : htmlToCleanPlainText(bodyHtmlFragment);
  } else {
    bodyHtmlFragment = markdownToEmailHtmlFragment(rawSource);
    bodyPlainText = markdownToPlainText(rawSource);
  }

  // Optional legacy sender sign-off (only when requested AND not already signed)
  if (input.senderName && !htmlAlreadySigned) {
    const cleanSender = input.senderName.trim();
    if (cleanSender && !bodyPlainText.toLowerCase().endsWith(cleanSender.toLowerCase())) {
      bodyPlainText = `${bodyPlainText}\n\n${cleanSender}`;
      bodyHtmlFragment = `${bodyHtmlFragment}\n<p style="margin:0 0 14px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1f2937;">${escapeHtmlText(cleanSender)}</p>`;
    }
  }

  // Apply centralized RM Group corporate signature & verbatim legal disclaimer strictly ONCE
  const sigConfig =
    input.corporateSignature !== undefined ? input.corporateSignature : DEFAULT_CORPORATE_SIGNATURE_CONFIG;
  const signed = applyCorporateSignature({
    html: bodyHtmlFragment,
    text: bodyPlainText,
    config: sigConfig,
    appUrl: input.appUrl,
  });

  let finalHtmlBody = signed.html;
  let finalText = signed.text;

  // Append clean unsubscribe footer if provided and not already present
  if (input.unsubscribeUrl) {
    const safeUnsub = validateEmailUrl(input.unsubscribeUrl);
    if (safeUnsub) {
      if (!finalText.includes(safeUnsub)) {
        finalText = `${finalText}\n\nIf you no longer want these emails, unsubscribe: ${safeUnsub}`;
      }
      if (!finalHtmlBody.includes(safeUnsub)) {
        finalHtmlBody = `${finalHtmlBody}\n<p style="margin:14px 0 0 0;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.5;color:#64748b;">If you no longer want these emails, <a href="${escapeHtmlText(safeUnsub)}" target="_blank" rel="noopener noreferrer" style="color:#475569;text-decoration:underline;">unsubscribe</a>.</p>`;
      }
    }
  }

  // Final validation: ensure zero raw Markdown symbols leaked into plain text or visible HTML text
  const leakedInText = detectRawMarkdownSyntax(finalText);
  const leakedInHtml = detectRawMarkdownSyntax(htmlToCleanPlainText(finalHtmlBody));
  if (leakedInText.length > 0 || leakedInHtml.length > 0) {
    throw new EmailRenderError(
      `Raw Markdown detected after rendering (${Array.from(new Set([...leakedInText, ...leakedInHtml])).join(', ')}).`,
      'UNRENDERED_MARKDOWN_DETECTED'
    );
  }

  const finalHtml =
    input.wrapDocument === false
      ? finalHtmlBody
      : wrapEmailHtmlDocument(finalHtmlBody, input.subject);

  return {
    html: finalHtml,
    text: finalText.trim(),
    signatureApplied: signed.applied,
  };
}
