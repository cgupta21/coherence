import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';

export const digest = value => createHash('sha256').update(value).digest('hex');
export function collectInlineScripts(client) {
  const { JSDOM } = createRequire(join(client, 'package.json'))('jsdom');
  const pages = [], hashes = new Set();
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith('.html')) {
        const html = readFileSync(file, 'utf8'), dom = new JSDOM(html), scriptHashes = [];
        try {
          for (const script of dom.window.document.querySelectorAll('script:not([src])')) {
            if (!['', 'text/javascript', 'application/javascript', 'module'].includes(script.getAttribute('type') || '')) continue;
            // HTML parsing normalizes newlines. Hash the script's exact UTF-8 text,
            // without trimming, unescaping JavaScript, or including its tags.
            const hash = createHash('sha256').update(script.textContent || '', 'utf8').digest('base64');
            hashes.add(hash); scriptHashes.push(hash);
          }
        } finally { dom.window.close(); }
        pages.push({ file: relative(join(client, '.next'), file).replaceAll('\\', '/'), sha256: digest(html), scriptHashes });
      }
    }
  }
  for (const directory of ['app', 'pages']) walk(join(client, '.next/server', directory));
  assert.ok(pages.length > 0, 'Generated HTML is required');
  return { scriptHashes: [...hashes].sort(), pages };
}

export function assertStaticRoutes(client) {
  const manifest = JSON.parse(readFileSync(join(client, '.next/prerender-manifest.json'), 'utf8'));
  const paths = JSON.parse(readFileSync(join(client, '.next/app-path-routes-manifest.json'), 'utf8'));
  assert.equal(Object.keys(manifest.dynamicRoutes).length, 0, 'Dynamic routes need a new CSP architecture review');
  for (const [key, route] of Object.entries(paths)) if (key.endsWith('/page')) {
    assert.equal(manifest.routes[route]?.compute, 'static', 'Unreviewed dynamic HTML route: ' + route);
  }
  return Object.keys(manifest.routes).sort();
}

export function verifyCoverage(policy, inventory) {
  const allowed = new Set(policy.scriptHashes);
  for (const page of inventory.pages) for (const hash of page.scriptHashes) {
    assert.ok(allowed.has(hash), 'Final HTML has an unauthorized script: ' + page.file);
  }
}

export function serializedPolicy(client, policy, mode) {
  const routes = JSON.parse(readFileSync(join(client, '.next/routes-manifest.json'), 'utf8'));
  const headers = routes.headers.flatMap(rule => rule.headers);
  const enforcing = headers.filter(header => header.key.toLowerCase() === 'content-security-policy');
  const reporting = headers.filter(header => header.key.toLowerCase() === 'content-security-policy-report-only');
  assert.equal(enforcing.length, 1, 'Exactly one enforcing policy must be serialized');
  const value = mode === 'report' ? reporting[0]?.value : enforcing[0].value;
  assert.ok(value, 'Expected CSP header is missing');
  assert.equal((value.match(/(?:^|;)\s*script-src\s/g) || []).length, 1);
  const source = value.split(';').find(directive => directive.trim().startsWith('script-src '));
  assert.ok(!source.includes("'unsafe-inline'") && !source.includes("'unsafe-eval'"));
  const actual = [...source.matchAll(/'sha256-([A-Za-z0-9+/=]+)'/g)].map(match => match[1]);
  assert.deepEqual(actual, policy.scriptHashes);
  assert.ok(Buffer.byteLength(value) <= 8192, 'CSP exceeds the local 8 KiB response-header budget');
  assert.ok(!enforcing[0].value.includes("'unsafe-eval'"), 'Production evaluation must remain blocked');
  return { csp: enforcing[0].value, reportOnly: reporting[0]?.value || null, cspBytes: Buffer.byteLength(enforcing[0].value), candidateBytes: Buffer.byteLength(value) };
}
