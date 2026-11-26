import { describe, expect, it } from 'vitest';
import { blockedRequestWarnings, isAllowedMeasureRequest, sanitizeMarkup } from './sandbox';

describe('isAllowedMeasureRequest', () => {
  const policy = { penpotBaseUrl: 'https://penpot.example.com/sub' };

  it('allows data: and blob: URLs', () => {
    expect(isAllowedMeasureRequest('data:image/png;base64,AAAA', 'GET')).toBe(true);
    expect(isAllowedMeasureRequest('blob:https://x/1234', 'GET')).toBe(true);
  });

  it('allows Google Fonts CSS and font files over https only', () => {
    expect(isAllowedMeasureRequest('https://fonts.googleapis.com/css2?family=Inter', 'GET')).toBe(
      true,
    );
    expect(isAllowedMeasureRequest('https://fonts.googleapis.com/css?family=Inter', 'GET')).toBe(
      true,
    );
    expect(isAllowedMeasureRequest('https://fonts.gstatic.com/s/inter/v1/a.woff2', 'GET')).toBe(
      true,
    );
    expect(isAllowedMeasureRequest('http://fonts.gstatic.com/s/inter/v1/a.woff2', 'GET')).toBe(
      false,
    );
    expect(isAllowedMeasureRequest('https://fonts.googleapis.com/other', 'GET')).toBe(false);
  });

  it("allows only the Penpot instance's font and media paths", () => {
    const base = 'https://penpot.example.com/sub';
    expect(isAllowedMeasureRequest(`${base}/fonts/sourcesanspro.woff2`, 'GET', policy)).toBe(true);
    expect(isAllowedMeasureRequest(`${base}/internal/gfonts/font/x.woff2`, 'GET', policy)).toBe(
      true,
    );
    expect(isAllowedMeasureRequest(`${base}/assets/by-file-media-id/123`, 'GET', policy)).toBe(
      true,
    );
    expect(isAllowedMeasureRequest(`${base}/api/rpc/command/get-profile`, 'GET', policy)).toBe(
      false,
    );
    expect(isAllowedMeasureRequest(`${base}/assets/x`, 'POST', policy)).toBe(false);
    expect(isAllowedMeasureRequest('https://penpot.example.com/fonts/x.woff2', 'GET', policy)).toBe(
      false,
    );
    expect(isAllowedMeasureRequest(`${base}/fonts/../api/x`, 'GET', policy)).toBe(false);
  });

  it('blocks local and LAN addresses', () => {
    for (const url of [
      'http://localhost:8080/x.png',
      'http://127.0.0.1:3450/api/rpc/command/update-file',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'file:///etc/passwd',
      'ws://127.0.0.1:1234/',
    ]) {
      expect(isAllowedMeasureRequest(url, 'GET', policy), url).toBe(false);
    }
  });

  it('falls back to PENPOT_BASE_URL when no policy is given', () => {
    const prev = process.env['PENPOT_BASE_URL'];
    process.env['PENPOT_BASE_URL'] = 'http://localhost:3450';
    try {
      expect(isAllowedMeasureRequest('http://localhost:3450/fonts/a.woff2', 'GET')).toBe(true);
      expect(isAllowedMeasureRequest('http://localhost:3450/api/x', 'GET')).toBe(false);
    } finally {
      if (prev === undefined) delete process.env['PENPOT_BASE_URL'];
      else process.env['PENPOT_BASE_URL'] = prev;
    }
  });
});

describe('sanitizeMarkup', () => {
  it('strips scripts, embeds, meta refresh, html imports and base', () => {
    const { html, warnings } = sanitizeMarkup(
      [
        '<div data-name="A">a</div>',
        '<script>alert(1)</script>',
        '<SCRIPT src="http://x/y.js"></SCRIPT>',
        '<iframe src="http://127.0.0.1/"></iframe>',
        '<object data="x.swf"><param name="a"></object>',
        '<embed src="x.swf">',
        '<meta http-equiv="refresh" content="0;url=http://127.0.0.1/">',
        '<link rel="import" href="http://x/y.html">',
        '<base href="http://127.0.0.1/">',
        '<p data-name="B">b</p>',
      ].join(''),
    );
    expect(html).toBe('<div data-name="A">a</div><p data-name="B">b</p>');
    expect(warnings.join('\n')).toMatch(/2 <script>/);
    expect(warnings.join('\n')).toMatch(/<iframe>\/<object>\/<embed>/);
    expect(warnings.join('\n')).toMatch(/refresh/);
    expect(warnings.join('\n')).toMatch(/import/);
  });

  it('does not let a removal splice a new <script> together', () => {
    const { html } = sanitizeMarkup('<scr<script></script>ipt>x()</scr<script></script>ipt>');
    expect(html.toLowerCase()).not.toContain('<script');
  });

  it('keeps legitimate markup untouched', () => {
    const src =
      '<div data-name="Card" style="background:url(data:image/png;base64,AA)"><a href="https://x.com">link</a></div>';
    expect(sanitizeMarkup(src)).toEqual({ html: src, warnings: [] });
  });
});

describe('blockedRequestWarnings', () => {
  it('deduplicates and caps the list', () => {
    const urls = Array.from({ length: 12 }, (_, i) => `http://127.0.0.1/${i}`);
    const warnings = blockedRequestWarnings([...urls, ...urls]);
    expect(warnings).toHaveLength(9);
    expect(warnings[0]).toMatch(/^blocked request to http:\/\/127\.0\.0\.1\/0/);
    expect(warnings[8]).toMatch(/4 more/);
  });
});
