import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSummaryText,
  isValidArticleNamespace,
  sanitizeWikipediaHtml,
  validateWikiTitleInput,
} from './wikipedia';

test('cleanSummaryText strips empty parentheticals left by IPA template removal', () => {
  assert.equal(
    cleanSummaryText('The potato () is a starchy tuberous vegetable ( ; ) native to the Americas.'),
    'The potato is a starchy tuberous vegetable native to the Americas.'
  );
});

test('validateWikiTitleInput strips control characters and rejects empty or huge inputs', () => {
  assert.equal(validateWikiTitleInput('  Quantum mechanics  '), 'Quantum mechanics');
  assert.equal(validateWikiTitleInput(''), null);
  assert.equal(validateWikiTitleInput('A'.repeat(250)), null);
});

test('isValidArticleNamespace filters out non-article Wikipedia namespaces', () => {
  assert.equal(isValidArticleNamespace('Albert Einstein'), true);
  assert.equal(isValidArticleNamespace('File:Example.jpg'), false);
  assert.equal(isValidArticleNamespace('Special:Random'), false);
  assert.equal(isValidArticleNamespace('Wikipedia:About'), false);
  assert.equal(isValidArticleNamespace('Category:Physics'), false);
  assert.equal(isValidArticleNamespace('Help:Contents'), false);
});

test('sanitizeWikipediaHtml removes scripts, hatnotes, event handlers, javascript: links, and non-article links while preserving valid wiki links', () => {
  const maliciousHtml = `
    <div class="mw-parser-output">
      <div class="hatnote">For other uses, see <a href="/wiki/Physics_(disambiguation)">Physics (disambiguation)</a>.</div>
      <script>alert('xss')</script>
      <p onclick="evil()">
        Read about <a href="/wiki/Quantum_mechanics#History" onmouseover="steal()">Quantum mechanics</a>
        and <a href="/wiki/File:Diagram.svg">Diagram</a>
        and <a href="/wiki/Nonexistent_page?action=edit&redlink=1" class="new">Redlink</a>
        and <a href="javascript:alert(1)">BadLink</a>
        and <a href="https://evil.example.com">External</a>.
      </p>
      <img src="https://evil.example.com/pixel.png" onerror="xss()" />
      <img src="//upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg" alt="Safe" onerror="xss()" />
      <h2>References</h2>
      <p><a href="/wiki/Secret_Reference_Link">Should be trimmed</a></p>
    </div>
  `;

  const result = sanitizeWikipediaHtml(maliciousHtml, 'Physics', 'Physics');

  // No script tags, hatnotes, or inline event handlers survive
  assert.equal(result.html.includes('<script'), false);
  assert.equal(result.html.includes('Physics (disambiguation)'), false);
  assert.equal(result.html.includes('onclick'), false);
  assert.equal(result.html.includes('onmouseover'), false);
  assert.equal(result.html.includes('onerror'), false);
  assert.equal(result.html.includes('javascript:'), false);
  assert.equal(result.html.includes('evil.example.com'), false);

  // Only valid Wikimedia image survives with https and no-referrer
  assert.equal(result.html.includes('https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg'), true);
  assert.equal(result.html.includes('referrerpolicy="no-referrer"'), true);

  // Only valid article link survives in links list (References section trimmed, File/redlink/external stripped)
  assert.deepEqual(result.links, ['Quantum mechanics']);
  assert.equal(result.html.includes('data-wiki-title="Quantum mechanics"'), true);
  assert.equal(result.html.includes('Secret_Reference_Link'), false);
});
