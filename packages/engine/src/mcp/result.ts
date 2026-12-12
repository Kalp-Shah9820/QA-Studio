/**
 * Parsing of Playwright MCP tool results. Text results come as markdown-like sections:
 *   ### Result / ### Error / ### Ran Playwright code / ### Page / ### Snapshot ...
 * Pure functions, unit-tested.
 */

export interface ParsedToolText {
  /** Section title (without "### ") -> body, in order of appearance. */
  sections: Record<string, string>;
  /** Body of "### Result", if any. */
  result: string | null;
  /** Body of "### Error", if any. */
  error: string | null;
  pageUrl: string | null;
  pageTitle: string | null;
}

/** Split tool text into its "### Title" sections. Text before the first heading goes under "". */
export function splitSections(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let title = '';
  let buf: string[] = [];
  const flush = () => {
    const body = buf.join('\n').trim();
    if (body || title) out[title] = out[title] ? `${out[title]}\n${body}` : body;
  };
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const m = /^### (.+?)\s*$/.exec(line);
    if (m) {
      flush();
      title = m[1] ?? '';
      buf = [];
    } else {
      buf.push(line);
    }
  }
  flush();
  if (out[''] === '') delete out[''];
  return out;
}

function sectionStarting(sections: Record<string, string>, prefix: string): string | null {
  for (const [k, v] of Object.entries(sections)) if (k === prefix || k.startsWith(`${prefix} `)) return v;
  return null;
}

export function parseToolText(text: string): ParsedToolText {
  const sections = splitSections(text);
  const page = sectionStarting(sections, 'Page') ?? '';
  const url = /^- Page URL:\s*(.+)$/m.exec(page)?.[1]?.trim() ?? null;
  const title = /^- Page Title:\s*(.*)$/m.exec(page)?.[1]?.trim() ?? null;
  return {
    sections,
    result: sectionStarting(sections, 'Result'),
    error: sectionStarting(sections, 'Error'),
    pageUrl: url,
    pageTitle: title,
  };
}

/**
 * The value returned by browser_evaluate. The MCP prints it as JSON (pretty or compact); `undefined`
 * prints as "undefined". Returns undefined when the result is not JSON.
 */
export function parseEvaluateResult(text: string): unknown {
  const { result } = parseToolText(text);
  if (result === null) return undefined;
  const body = result.trim();
  if (body === '' || body === 'undefined') return undefined;
  try {
    return JSON.parse(body);
  } catch {
    // Some versions wrap the value in a code fence.
    const fenced = /^```(?:json)?\n([\s\S]*?)\n```$/.exec(body)?.[1];
    if (fenced !== undefined) {
      try {
        return JSON.parse(fenced);
      } catch {
        /* fall through */
      }
    }
    return body;
  }
}

export interface ConsoleLine {
  level: string;
  text: string;
}

/** Lines like "[ERROR] message @ http://x/y.js:1" from browser_console_messages. */
export function parseConsoleMessages(text: string): ConsoleLine[] {
  const body = parseToolText(text).result ?? text;
  const out: ConsoleLine[] = [];
  for (const raw of body.split('\n')) {
    const m = /^\s*(?:- |\d+\.\s+)?\[([A-Za-z]+)\]\s*(.*)$/.exec(raw);
    if (m) out.push({ level: (m[1] ?? '').toLowerCase(), text: (m[2] ?? '').trim() });
  }
  return out;
}

export interface NetworkLine {
  method: string;
  url: string;
  status: number | null;
  statusText: string | null;
}

/** Lines like "[GET] http://x/a.png => [404] Not Found" from browser_network_requests. */
export function parseNetworkRequests(text: string): NetworkLine[] {
  const body = parseToolText(text).result ?? text;
  const out: NetworkLine[] = [];
  for (const raw of body.split('\n')) {
    const m = /^\s*(?:- |\d+\.\s+)?\[([A-Z]+)\]\s+(\S+)(?:\s+=>\s+\[(\d{3})\]\s*(.*))?/.exec(raw);
    if (!m) continue;
    out.push({
      method: m[1] ?? '',
      url: m[2] ?? '',
      status: m[3] ? Number(m[3]) : null,
      statusText: m[4]?.trim() || null,
    });
  }
  return out;
}

/** Cut long text for logs, keeping the start. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}... [${text.length - max} more chars]`;
}
