import type { SanitizedArticle, SearchSuggestion } from '../shared/types';
import { CURATED_ROUTES } from '../shared/gameLogic';

const WIKIPEDIA_API_BASE = 'https://en.wikipedia.org/w/api.php';

const BLOCKED_NAMESPACES = [
  'file:',
  'image:',
  'media:',
  'special:',
  'wikipedia:',
  'wp:',
  'help:',
  'talk:',
  'user:',
  'user talk:',
  'template:',
  'template talk:',
  'category:',
  'portal:',
  'draft:',
  'module:',
  'mediawiki:',
  'timedtext:',
  'book:',
  'mos:',
];

const CUTOFF_HEADINGS = new Set([
  'references',
  'external links',
  'further reading',
  'notes',
  'bibliography',
  'citations',
  'sources',
  'works cited',
]);

const ALLOWED_TAGS = new Set([
  'P',
  'H2',
  'H3',
  'H4',
  'A',
  'UL',
  'OL',
  'LI',
  'B',
  'STRONG',
  'I',
  'EM',
  'BLOCKQUOTE',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TH',
  'TD',
  'FIGURE',
  'FIGCAPTION',
  'IMG',
  'SUP',
  'SUB',
  'SPAN',
  'DIV',
  'DL',
  'DT',
  'DD',
  'BR',
  'CAPTION',
  'SMALL',
]);

function cleanSummary(raw: string): string {
  return raw
    .replace(/\(\s*[;,]?\s*\)/g, '')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function isArticleNamespace(title: string): boolean {
  const lower = title.trim().toLowerCase();
  return lower.length > 0 && !BLOCKED_NAMESPACES.some((ns) => lower.startsWith(ns));
}

async function fetchWikiJson<T>(params: Record<string, string>): Promise<T> {
  const url = new URL(WIKIPEDIA_API_BASE);
  url.searchParams.set('origin', '*');
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  const res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`Wikipedia API responded with ${res.status}`);
  }
  return (await res.json()) as T;
}

export function sanitizeBrowserWikiHtml(
  rawHtml: string,
  canonicalTitle: string,
  requestedTitle: string
): SanitizedArticle {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div id="ws-root">${rawHtml}</div>`, 'text/html');
  const root = doc.getElementById('ws-root');
  if (!root) {
    return {
      title: canonicalTitle,
      requestedTitle,
      summary: `Wikipedia article on ${canonicalTitle}.`,
      html: '<p>Unable to parse article.</p>',
      links: [],
      source: 'wikipedia',
    };
  }

  root
    .querySelectorAll(
      [
        'script',
        'style',
        'iframe',
        'object',
        'embed',
        'form',
        'input',
        'button',
        'textarea',
        'select',
        'meta',
        'link',
        'noscript',
        'svg',
        'audio',
        'video',
        'source',
        'template',
        '.mw-editsection',
        '.hatnote',
        '.dablink',
        '.rellink',
        '.navbox',
        '.vertical-navbox',
        '.navbox-styles',
        '.sistersitebox',
        '.metadata',
        '.reflist',
        '.mw-references-wrap',
        '.reference',
        'sup.reference',
        '.ambox',
        '.mbox-small',
        '.noprint',
        '.shortdescription',
        '#toc',
        '.toc',
        '.mw-empty-elt',
        '.portal',
        '.portal-bar',
        '.authority-control',
        '.catlinks',
      ].join(',')
    )
    .forEach((el) => el.remove());

  const trimTrailing = (container: Element) => {
    let cutting = false;
    Array.from(container.children).forEach((child) => {
      if (cutting) {
        child.remove();
        return;
      }
      const isH2 = child.matches('h2, .mw-heading2');
      const text = isH2 ? (child.textContent || '').replace(/\[edit\]/gi, '').trim().toLowerCase() : '';
      if (text && CUTOFF_HEADINGS.has(text)) {
        cutting = true;
        child.remove();
      }
    });
  };

  trimTrailing(root);
  const parserOut = root.querySelector(':scope > .mw-parser-output');
  if (parserOut) trimTrailing(parserOut);

  const linkSet = new Set<string>();

  const cleanNode = (node: Node): Node | null => {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(node.textContent || '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return null;

    const el = node as Element;
    const tag = el.tagName.toUpperCase();

    if (!ALLOWED_TAGS.has(tag)) {
      const frag = document.createDocumentFragment();
      el.childNodes.forEach((c) => {
        const cleaned = cleanNode(c);
        if (cleaned) frag.appendChild(cleaned);
      });
      return frag;
    }

    if (tag === 'A') {
      const href = (el.getAttribute('href') || '').trim();
      const cls = (el.getAttribute('class') || '').toLowerCase();
      const isRed = cls.includes('new') || href.includes('redlink=1');

      if (!isRed && href.startsWith('/wiki/')) {
        const rawPath = href.slice('/wiki/'.length).split('#')[0].split('?')[0];
        let decoded = '';
        try {
          decoded = decodeURIComponent(rawPath).replace(/_/g, ' ').trim();
        } catch {
          decoded = '';
        }
        if (decoded && isArticleNamespace(decoded)) {
          const a = document.createElement('a');
          a.setAttribute('href', '#wiki');
          a.setAttribute('data-wiki-title', decoded);
          linkSet.add(decoded);
          el.childNodes.forEach((c) => {
            const cleaned = cleanNode(c);
            if (cleaned) a.appendChild(cleaned);
          });
          return a;
        }
      }

      const frag = document.createDocumentFragment();
      el.childNodes.forEach((c) => {
        const cleaned = cleanNode(c);
        if (cleaned) frag.appendChild(cleaned);
      });
      return frag;
    }

    if (tag === 'IMG') {
      let src = (el.getAttribute('src') || '').trim();
      if (src.startsWith('//upload.wikimedia.org/')) src = `https:${src}`;
      if (!src.startsWith('https://upload.wikimedia.org/')) return null;
      const img = document.createElement('img');
      img.setAttribute('src', src);
      img.setAttribute('alt', (el.getAttribute('alt') || canonicalTitle).slice(0, 160));
      img.setAttribute('loading', 'lazy');
      img.setAttribute('referrerpolicy', 'no-referrer');
      return img;
    }

    const out = document.createElement(tag.toLowerCase());
    if (tag === 'TD' || tag === 'TH') {
      const cs = el.getAttribute('colspan');
      const rs = el.getAttribute('rowspan');
      if (cs && /^\d+$/.test(cs)) out.setAttribute('colspan', cs);
      if (rs && /^\d+$/.test(rs)) out.setAttribute('rowspan', rs);
    }
    el.childNodes.forEach((c) => {
      const cleaned = cleanNode(c);
      if (cleaned) out.appendChild(cleaned);
    });
    return out;
  };

  const outWrapper = document.createElement('div');
  root.childNodes.forEach((c) => {
    const cleaned = cleanNode(c);
    if (cleaned) outWrapper.appendChild(cleaned);
  });

  let summary = '';
  outWrapper.querySelectorAll('p').forEach((p) => {
    if (summary) return;
    const text = cleanSummary(p.textContent || '');
    if (text.length >= 40) {
      summary = text.slice(0, 260) + (text.length > 260 ? '…' : '');
    }
  });

  return {
    title: canonicalTitle,
    requestedTitle,
    summary: summary || `Wikipedia article on ${canonicalTitle}.`,
    html: outWrapper.innerHTML || '<p>No article content available.</p>',
    links: Array.from(linkSet),
    source: 'wikipedia',
  };
}

export async function fetchBrowserWikipediaArticle(title: string): Promise<SanitizedArticle> {
  interface ParseRes {
    parse?: { title: string; text?: string };
    error?: { info?: string };
  }
  const data = await fetchWikiJson<ParseRes>({
    action: 'parse',
    page: title,
    prop: 'text',
    redirects: '1',
    format: 'json',
    formatversion: '2',
    disableeditsection: '1',
    disabletoc: '1',
  });
  if (data.error || !data.parse?.text) {
    throw new Error(data.error?.info || `Article "${title}" not found.`);
  }
  return sanitizeBrowserWikiHtml(data.parse.text, data.parse.title, title);
}

export async function fetchBrowserArticleSummary(
  title: string
): Promise<{ title: string; summary: string }> {
  try {
    interface ExtractRes {
      query?: { pages?: Array<{ title?: string; extract?: string; missing?: boolean }> };
    }
    const data = await fetchWikiJson<ExtractRes>({
      action: 'query',
      titles: title,
      prop: 'extracts',
      exintro: '1',
      explaintext: '1',
      exsentences: '2',
      redirects: '1',
      format: 'json',
      formatversion: '2',
    });
    const page = data.query?.pages?.[0];
    if (page && !page.missing && page.title) {
      return {
        title: page.title,
        summary: cleanSummary(page.extract || `Wikipedia article about ${page.title}.`).slice(0, 260),
      };
    }
  } catch {
    // Ignore errors
  }
  return { title, summary: `Navigate through blue Wikipedia links to reach "${title}".` };
}

export async function searchBrowserWikipediaTitles(query: string): Promise<SearchSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  try {
    type OpenSearchRes = [string, string[], string[], string[]];
    const data = await fetchWikiJson<OpenSearchRes>({
      action: 'opensearch',
      search: trimmed,
      limit: '8',
      namespace: '0',
      format: 'json',
    });
    const titles = Array.isArray(data[1]) ? data[1] : [];
    const descs = Array.isArray(data[2]) ? data[2] : [];
    return titles.map((t, i) => ({ title: t, description: descs[i] || '' }));
  } catch {
    return [];
  }
}

export async function fetchBrowserRandomPair(): Promise<{ startTitle: string; targetTitle: string }> {
  try {
    interface RandomRes {
      query?: { random?: Array<{ title: string }> };
    }
    const data = await fetchWikiJson<RandomRes>({
      action: 'query',
      list: 'random',
      rnnamespace: '0',
      rnlimit: '6',
      format: 'json',
      formatversion: '2',
    });
    const picks = (data.query?.random || [])
      .map((r) => r.title)
      .filter((t) => isArticleNamespace(t) && !t.includes('(disambiguation)'));
    if (picks.length >= 2) {
      return { startTitle: picks[0], targetTitle: picks[1] };
    }
  } catch {
    // Fallback to curated pair
  }
  const pair = CURATED_ROUTES[Math.floor(Math.random() * CURATED_ROUTES.length)];
  return { startTitle: pair.startTitle, targetTitle: pair.targetTitle };
}
