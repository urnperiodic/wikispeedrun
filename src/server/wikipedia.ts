import * as cheerio from 'cheerio';
import type { SanitizedArticle, SearchSuggestion } from '../shared/types';
import { CURATED_ROUTES, normalizeWikiTitle } from '../shared/gameLogic';

// Hardcoded constant Wikipedia API endpoint (SSRF prevention: never accept arbitrary URLs)
const WIKIPEDIA_API_BASE = 'https://en.wikipedia.org/w/api.php';
const USER_AGENT = 'WikiSprintMultiplayer/1.0 (https://wikisprint.local; educational speedrun app)';
const FETCH_TIMEOUT_MS = 7000;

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

const CUTOFF_SECTION_HEADINGS = new Set([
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
  'p',
  'h2',
  'h3',
  'h4',
  'a',
  'ul',
  'ol',
  'li',
  'b',
  'strong',
  'i',
  'em',
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'figure',
  'figcaption',
  'img',
  'sup',
  'sub',
  'span',
  'div',
  'dl',
  'dt',
  'dd',
  'br',
  'caption',
  'small',
]);

// Bounded in-memory cache for fast simultaneous 4-6 player loads
const ARTICLE_CACHE_MAX = 120;
const articleCache = new Map<string, SanitizedArticle>();
const summaryCache = new Map<string, { title: string; summary: string }>();

function cacheArticle(key: string, article: SanitizedArticle): void {
  if (articleCache.size >= ARTICLE_CACHE_MAX) {
    const oldestKey = articleCache.keys().next().value;
    if (oldestKey) articleCache.delete(oldestKey);
  }
  articleCache.set(key, article);
}

export function cleanSummaryText(raw: string): string {
  return raw
    .replace(/\(\s*[;,]?\s*\)/g, '')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateWikiTitleInput(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!cleaned || cleaned.length > 220) return null;
  return cleaned;
}

export function isValidArticleNamespace(title: string): boolean {
  const lower = title.trim().toLowerCase();
  if (!lower) return false;
  return !BLOCKED_NAMESPACES.some((ns) => lower.startsWith(ns));
}

export function sanitizeWikipediaHtml(
  rawHtml: string,
  canonicalTitle: string,
  requestedTitle: string
): SanitizedArticle {
  const $ = cheerio.load(`<div id="ws-root">${rawHtml}</div>`);
  const $root = $('#ws-root');

  // 1. Remove dangerous tags and noisy Wikipedia chrome
  $root
    .find(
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
    .remove();

  // 2. Trim trailing References / External links / Notes sections to keep speedruns crisp
  let shouldRemoveRest = false;
  $root.children().each((_, el) => {
    if (shouldRemoveRest) {
      $(el).remove();
      return;
    }
    const $el = $(el);
    const headingText = $el.is('h2, .mw-heading2')
      ? $el.text().replace(/\[edit\]/gi, '').trim().toLowerCase()
      : '';
    if (headingText && CUTOFF_SECTION_HEADINGS.has(headingText)) {
      shouldRemoveRest = true;
      $el.remove();
    }
  });

  // Also unwrap .mw-parser-output if present as single wrapper
  const $parserOutput = $root.children('.mw-parser-output');
  if ($parserOutput.length > 0) {
    let trimInner = false;
    $parserOutput.children().each((_, el) => {
      if (trimInner) {
        $(el).remove();
        return;
      }
      const $el = $(el);
      const headingText = $el.is('h2, .mw-heading2')
        ? $el.text().replace(/\[edit\]/gi, '').trim().toLowerCase()
        : '';
      if (headingText && CUTOFF_SECTION_HEADINGS.has(headingText)) {
        trimInner = true;
        $el.remove();
      }
    });
  }

  // 3. Enforce strict tag allowlist and strip all unsafe attributes
  const linkSet = new Set<string>();

  $root.find('*').each((_, el) => {
    if (el.type !== 'tag') return;
    const tagName = el.tagName.toLowerCase();
    const $el = $(el);

    if (!ALLOWED_TAGS.has(tagName)) {
      // Preserve readable text of harmless inline wrappers, drop structural unknown tags
      $el.replaceWith($el.contents());
      return;
    }

    if (tagName === 'a') {
      const href = ($el.attr('href') || '').trim();
      const classAttr = ($el.attr('class') || '').toLowerCase();
      const isRedlink = classAttr.includes('new') || href.includes('redlink=1');

      if (!isRedlink && href.startsWith('/wiki/')) {
        const rawPath = href.slice('/wiki/'.length).split('#')[0].split('?')[0];
        let decoded = '';
        try {
          decoded = decodeURIComponent(rawPath).replace(/_/g, ' ').trim();
        } catch {
          decoded = '';
        }

        if (decoded && isValidArticleNamespace(decoded)) {
          // Rebuild attributes cleanly: only safe data-wiki-title and href="#wiki"
          const attrs = Object.keys(el.attribs || {});
          for (const attr of attrs) $el.removeAttr(attr);
          $el.attr('href', '#wiki');
          $el.attr('data-wiki-title', decoded);
          linkSet.add(decoded);
          return;
        }
      }

      // Unwrap external links, javascript: links, non-article links, redlinks into plain text
      $el.replaceWith($el.contents());
      return;
    }

    if (tagName === 'img') {
      let src = ($el.attr('src') || '').trim();
      if (src.startsWith('//upload.wikimedia.org/')) {
        src = `https:${src}`;
      }
      if (!src.startsWith('https://upload.wikimedia.org/')) {
        $el.remove();
        return;
      }
      const alt = ($el.attr('alt') || canonicalTitle).slice(0, 160);
      const attrs = Object.keys(el.attribs || {});
      for (const attr of attrs) $el.removeAttr(attr);
      $el.attr('src', src);
      $el.attr('alt', alt);
      $el.attr('loading', 'lazy');
      $el.attr('referrerpolicy', 'no-referrer');
      return;
    }

    // Strip ALL attributes from other tags except safe table spans
    const keepColspan = tagName === 'td' || tagName === 'th' ? $el.attr('colspan') : undefined;
    const keepRowspan = tagName === 'td' || tagName === 'th' ? $el.attr('rowspan') : undefined;
    const attrs = Object.keys(el.attribs || {});
    for (const attr of attrs) {
      $el.removeAttr(attr);
    }
    if (keepColspan && /^\d+$/.test(keepColspan)) $el.attr('colspan', keepColspan);
    if (keepRowspan && /^\d+$/.test(keepRowspan)) $el.attr('rowspan', keepRowspan);
  });

  // Extract concise plain-text lead summary from first meaningful paragraph
  let summary = '';
  $root.find('p').each((_, el) => {
    if (summary) return;
    const text = cleanSummaryText($(el).text());
    if (text.length >= 40) {
      summary = text.slice(0, 260) + (text.length > 260 ? '…' : '');
    }
  });

  return {
    title: canonicalTitle,
    requestedTitle,
    summary: summary || `Wikipedia encyclopedia article on ${canonicalTitle}.`,
    html: $root.html() || '<p>No article body available.</p>',
    links: Array.from(linkSet),
    source: 'wikipedia',
  };
}

async function fetchJsonWithTimeout<T>(params: Record<string, string>): Promise<T> {
  const url = new URL(WIKIPEDIA_API_BASE);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Wikipedia API responded with HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchWikipediaArticle(rawTitle: string): Promise<SanitizedArticle> {
  const validTitle = validateWikiTitleInput(rawTitle);
  if (!validTitle) {
    throw new Error('Invalid article title.');
  }

  const cacheKey = normalizeWikiTitle(validTitle);
  const cached = articleCache.get(cacheKey);
  if (cached) return cached;

  try {
    interface ParseResponse {
      parse?: {
        title: string;
        text?: string;
      };
      error?: {
        info?: string;
      };
    }

    const data = await fetchJsonWithTimeout<ParseResponse>({
      action: 'parse',
      page: validTitle,
      prop: 'text',
      redirects: '1',
      format: 'json',
      formatversion: '2',
      disableeditsection: '1',
      disabletoc: '1',
    });

    if (data.error || !data.parse || !data.parse.text) {
      throw new Error(data.error?.info || `Article "${validTitle}" not found.`);
    }

    const sanitized = sanitizeWikipediaHtml(data.parse.text, data.parse.title, validTitle);
    cacheArticle(cacheKey, sanitized);
    cacheArticle(normalizeWikiTitle(sanitized.title), sanitized);
    summaryCache.set(normalizeWikiTitle(sanitized.title), {
      title: sanitized.title,
      summary: sanitized.summary,
    });
    return sanitized;
  } catch (err) {
    const fallback = getFallbackArticle(validTitle);
    if (fallback) {
      return fallback;
    }
    throw err instanceof Error ? err : new Error('Unable to load Wikipedia article.');
  }
}

export async function fetchArticleSummary(rawTitle: string): Promise<{ title: string; summary: string }> {
  const validTitle = validateWikiTitleInput(rawTitle);
  if (!validTitle) {
    return { title: rawTitle, summary: '' };
  }
  const key = normalizeWikiTitle(validTitle);
  const cached = summaryCache.get(key);
  if (cached) return cached;

  try {
    interface ExtractResponse {
      query?: {
        pages?: Array<{
          title?: string;
          extract?: string;
          missing?: boolean;
        }>;
      };
    }

    const data = await fetchJsonWithTimeout<ExtractResponse>({
      action: 'query',
      titles: validTitle,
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
      const cleanedExtract = cleanSummaryText(page.extract || '');
      const result = {
        title: page.title,
        summary: (cleanedExtract || `Wikipedia article about ${page.title}.`).slice(0, 260),
      };
      summaryCache.set(key, result);
      summaryCache.set(normalizeWikiTitle(result.title), result);
      return result;
    }
  } catch {
    // Fall through to offline summary if network blocked
  }

  const fb = getFallbackArticle(validTitle);
  if (fb) return { title: fb.title, summary: fb.summary };
  return { title: validTitle, summary: `Reach the Wikipedia article "${validTitle}" by clicking blue internal links.` };
}

export async function searchWikipediaTitles(rawQuery: string): Promise<SearchSuggestion[]> {
  const query = validateWikiTitleInput(rawQuery);
  if (!query || query.length < 2) return [];

  try {
    type OpenSearchResult = [string, string[], string[], string[]];
    const data = await fetchJsonWithTimeout<OpenSearchResult>({
      action: 'opensearch',
      search: query,
      limit: '8',
      namespace: '0',
      format: 'json',
    });

    const titles = Array.isArray(data[1]) ? data[1] : [];
    const descs = Array.isArray(data[2]) ? data[2] : [];
    return titles.map((title, idx) => ({
      title,
      description: descs[idx] || '',
    }));
  } catch {
    // Offline fallback search over curated & fallback articles
    const q = query.toLowerCase();
    const seen = new Set<string>();
    const results: SearchSuggestion[] = [];
    for (const item of Object.values(FALLBACK_ARTICLES)) {
      if (item.title.toLowerCase().includes(q) && !seen.has(item.title)) {
        seen.add(item.title);
        results.push({ title: item.title, description: item.summary.slice(0, 80) });
      }
    }
    for (const r of CURATED_ROUTES) {
      for (const t of [r.startTitle, r.targetTitle]) {
        if (t.toLowerCase().includes(q) && !seen.has(t)) {
          seen.add(t);
          results.push({ title: t, description: r.category });
        }
      }
    }
    return results.slice(0, 8);
  }
}

export async function fetchRandomArticlePair(): Promise<{ startTitle: string; targetTitle: string }> {
  try {
    interface RandomResponse {
      query?: {
        random?: Array<{ title: string }>;
      };
    }

    const data = await fetchJsonWithTimeout<RandomResponse>({
      action: 'query',
      list: 'random',
      rnnamespace: '0',
      rnlimit: '6',
      format: 'json',
      formatversion: '2',
    });

    const candidates = (data.query?.random || [])
      .map((r) => r.title)
      .filter((t) => isValidArticleNamespace(t) && !t.includes('(disambiguation)'));

    if (candidates.length >= 2) {
      return { startTitle: candidates[0], targetTitle: candidates[1] };
    }
  } catch {
    // Fall back to curated pair
  }

  const pick = CURATED_ROUTES[Math.floor(Math.random() * CURATED_ROUTES.length)];
  return { startTitle: pick.startTitle, targetTitle: pick.targetTitle };
}

// Resilient offline encyclopedia graph used ONLY if live en.wikipedia.org is unreachable
const FALLBACK_ARTICLES: Record<string, { title: string; summary: string; paragraphs: string[] }> = {
  potato: {
    title: 'Potato',
    summary: 'The potato is a starchy root vegetable native to the Americas and a staple food worldwide.',
    paragraphs: [
      'The <b>potato</b> is a starchy <a href="/wiki/Botany">plant</a> tuber native to <a href="/wiki/South_America">South America</a>. Introduced to <a href="/wiki/Europe">Europe</a> in the 16th century, it became a major staple crop studied extensively in <a href="/wiki/Agriculture">agriculture</a> and <a href="/wiki/Chemistry">chemistry</a>.',
      'During the <a href="/wiki/Industrial_Revolution">Industrial Revolution</a>, abundant potato harvests helped fuel rapid urban population growth across <a href="/wiki/Germany">Germany</a>, <a href="/wiki/France">France</a>, and the <a href="/wiki/United_Kingdom">United Kingdom</a>.',
      'Modern starch research connects food science with <a href="/wiki/Physics">physics</a>, crystallography, and molecular <a href="/wiki/DNA">DNA</a> sequencing.',
    ],
  },
  physics: {
    title: 'Physics',
    summary: 'Physics is the scientific study of matter, its fundamental constituents, motion, energy, and force.',
    paragraphs: [
      '<b>Physics</b> is one of the oldest academic disciplines, closely linked to <a href="/wiki/Astronomy">astronomy</a>, <a href="/wiki/Mathematics">mathematics</a>, and <a href="/wiki/Chemistry">chemistry</a>.',
      'In the early 20th century, breakthroughs by <a href="/wiki/Albert_Einstein">Albert Einstein</a>, Max Planck, and Niels Bohr established <a href="/wiki/Quantum_mechanics">Quantum mechanics</a> and relativity.',
      'Applied physics enabled the exploration of the <a href="/wiki/Moon">Moon</a>, <a href="/wiki/Mars">Mars</a>, and the rise of the <a href="/wiki/Internet">Internet</a>.',
    ],
  },
  'quantum mechanics': {
    title: 'Quantum mechanics',
    summary: 'Quantum mechanics is a fundamental theory in physics describing nature at atomic and subatomic scales.',
    paragraphs: [
      '<b>Quantum mechanics</b> describes the physical properties of nature at the scale of atoms and subatomic particles. It is the foundation of modern <a href="/wiki/Physics">physics</a> and <a href="/wiki/Chemistry">chemistry</a>.',
      'Key pioneers include <a href="/wiki/Albert_Einstein">Albert Einstein</a>, Erwin Schrödinger, and Werner Heisenberg, whose work in <a href="/wiki/Germany">Germany</a> and <a href="/wiki/Europe">Europe</a> reshaped science.',
    ],
  },
  coffee: {
    title: 'Coffee',
    summary: 'Coffee is a brewed beverage prepared from roasted coffee beans grown in tropical regions.',
    paragraphs: [
      '<b>Coffee</b> is a popular beverage brewed from roasted seeds of Coffea plants, grown widely in <a href="/wiki/South_America">South America</a> and East Africa.',
      'European coffeehouses in <a href="/wiki/France">France</a> and the <a href="/wiki/United_Kingdom">United Kingdom</a> were hubs of debate for thinkers in <a href="/wiki/Mathematics">mathematics</a>, <a href="/wiki/Physics">physics</a>, and <a href="/wiki/Astronomy">astronomy</a>.',
    ],
  },
  astronomy: {
    title: 'Astronomy',
    summary: 'Astronomy is the natural science that studies celestial objects and phenomena.',
    paragraphs: [
      '<b>Astronomy</b> examines planets, stars, and galaxies using <a href="/wiki/Physics">physics</a> and <a href="/wiki/Mathematics">mathematics</a>.',
      'Human spaceflight reached the <a href="/wiki/Moon">Moon</a> during <a href="/wiki/Apollo_11">Apollo 11</a>, and robotic rovers now explore <a href="/wiki/Mars">Mars</a>.',
    ],
  },
  moon: {
    title: 'Moon',
    summary: 'The Moon is Earth\'s only natural satellite and the fifth-largest satellite in the Solar System.',
    paragraphs: [
      'The <b>Moon</b> orbits Earth and is the only celestial body beyond Earth visited by humans, beginning with <a href="/wiki/Apollo_11">Apollo 11</a> in 1969.',
      'Its gravitational pull creates Earth\'s ocean tides and is a central object of study in <a href="/wiki/Astronomy">astronomy</a> and <a href="/wiki/Physics">physics</a>.',
    ],
  },
  'albert einstein': {
    title: 'Albert Einstein',
    summary: 'Albert Einstein was a German-born theoretical physicist who developed the theory of relativity.',
    paragraphs: [
      '<b>Albert Einstein</b> (1879–1955) was a theoretical physicist born in <a href="/wiki/Germany">Germany</a>. He made pivotal contributions to <a href="/wiki/Physics">physics</a> and <a href="/wiki/Quantum_mechanics">Quantum mechanics</a>.',
      'His discoveries influenced <a href="/wiki/Astronomy">astronomy</a>, <a href="/wiki/Mathematics">mathematics</a>, and modern technology.',
    ],
  },
  europe: {
    title: 'Europe',
    summary: 'Europe is a continent located entirely in the Northern Hemisphere and mostly in the Eastern Hemisphere.',
    paragraphs: [
      '<b>Europe</b> includes nations such as <a href="/wiki/France">France</a>, <a href="/wiki/Germany">Germany</a>, Italy, and the <a href="/wiki/United_Kingdom">United Kingdom</a>.',
      'It was the center of the <a href="/wiki/Roman_Empire">Roman Empire</a>, the <a href="/wiki/Industrial_Revolution">Industrial Revolution</a>, and major events of <a href="/wiki/World_War_II">World War II</a>.',
    ],
  },
  france: {
    title: 'France',
    summary: 'France is a country in Western Europe known for its history, cuisine, art, and science.',
    paragraphs: [
      '<b>France</b> is home to Paris and the <a href="/wiki/Eiffel_Tower">Eiffel Tower</a>, situated in Western <a href="/wiki/Europe">Europe</a>.',
      'French scientists contributed profoundly to <a href="/wiki/Physics">physics</a>, <a href="/wiki/Chemistry">chemistry</a>, and <a href="/wiki/Astronomy">astronomy</a>.',
    ],
  },
  germany: {
    title: 'Germany',
    summary: 'Germany is a country in Central Europe with a major influence on science, philosophy, and industry.',
    paragraphs: [
      '<b>Germany</b> is a Central <a href="/wiki/Europe">European</a> nation that was the birthplace of <a href="/wiki/Albert_Einstein">Albert Einstein</a> and early <a href="/wiki/Quantum_mechanics">Quantum mechanics</a>.',
      'Its history spans the <a href="/wiki/Industrial_Revolution">Industrial Revolution</a> and <a href="/wiki/World_War_II">World War II</a>.',
    ],
  },
  'eiffel tower': {
    title: 'Eiffel Tower',
    summary: 'The Eiffel Tower is a wrought-iron lattice tower on the Champ de Mars in Paris, France.',
    paragraphs: [
      'The <b>Eiffel Tower</b> was constructed in <a href="/wiki/France">France</a> for the 1889 World\'s Fair, near the National Museum of Natural History where <a href="/wiki/Dinosaur">Dinosaur</a> fossils are exhibited.',
      'It became a global icon of <a href="/wiki/Europe">Europe</a> and modern engineering <a href="/wiki/Physics">physics</a>.',
    ],
  },
  dinosaur: {
    title: 'Dinosaur',
    summary: 'Dinosaurs are a diverse group of reptiles that dominated terrestrial ecosystems for over 160 million years.',
    paragraphs: [
      '<b>Dinosaurs</b> first appeared during the Triassic period and include modern birds such as the <a href="/wiki/Penguin">Penguin</a>.',
      'Fossil studies connect paleontology with <a href="/wiki/DNA">DNA</a> research, <a href="/wiki/Europe">Europe</a>, and <a href="/wiki/South_America">South America</a>.',
    ],
  },
};

function getFallbackArticle(rawTitle: string): SanitizedArticle | null {
  const key = normalizeWikiTitle(rawTitle);
  const entry = FALLBACK_ARTICLES[key];
  if (!entry) return null;

  const rawHtml = entry.paragraphs.map((p) => `<p>${p}</p>`).join('');
  const sanitized = sanitizeWikipediaHtml(rawHtml, entry.title, rawTitle);
  return {
    ...sanitized,
    summary: entry.summary,
    source: 'fallback',
  };
}
