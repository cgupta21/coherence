/** Supported two-pass Next build. Never edits Next's generated HTML or route headers. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { collectInlineScripts, assertStaticRoutes, verifyCoverage, serializedPolicy } from './csp-build-lib.mjs';

const client = resolve(fileURLToPath(new URL('../client/', import.meta.url)));
if (resolve(process.cwd()) !== client) throw new Error('Run the package build from client/');
const mode = process.argv[2] === '--report-only' ? 'report' : 'enforce';
if (process.argv.length > 3 || (process.argv[2] && mode !== 'report')) throw new Error('Only --report-only is supported');
const directory = join(client, 'security/.generated'); mkdirSync(directory, { recursive: true });
const lock = join(directory, 'build.lock'), descriptor = openSync(lock, 'wx');
const manifest = join(directory, 'csp-policy.json'), verification = join(directory, 'csp-verification.json');
const buildId = randomBytes(16).toString('hex'), passes = [];
const policy = { format: 1, state: 'collecting', buildId, scriptHashes: [] };
function save(file, value) { writeFileSync(file, JSON.stringify(value, null, 2) + '\n'); }
async function build(stage) {
  const start = performance.now();
  console.log('CSP build pass: ' + stage + ' (' + buildId + ')');
  const child = spawn(process.execPath, [join(client, 'node_modules/next/dist/bin/next'), 'build'], { cwd: client, env: { ...process.env, NODE_ENV: 'production', COHERENCE_CSP_STAGE: stage }, windowsHide: true, stdio: 'inherit' });
  const exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => code === null ? reject(new Error('Next build interrupted: ' + signal)) : resolve(code)); });
  passes.push({ stage, exit, seconds: (performance.now() - start) / 1000 });
  if (exit !== 0) throw new Error('CSP ' + stage + ' pass failed: ' + exit);
  if (readFileSync(join(client, '.next/BUILD_ID'), 'utf8').trim() !== buildId) throw new Error('Next ignored the CSP build identity');
}
try {
  save(manifest, policy); save(verification, { state: 'pending', buildId });
  await build('collect');
  const routes = assertStaticRoutes(client), collected = collectInlineScripts(client);
  if (!collected.scriptHashes.length || collected.scriptHashes.length > 130) throw new Error('CSP hash inventory is empty or exceeds its budget');
  policy.state = 'ready'; policy.scriptHashes = collected.scriptHashes; save(manifest, policy);
  await build(mode);
  const finalRoutes = assertStaticRoutes(client), final = collectInlineScripts(client);
  if (JSON.stringify(routes) !== JSON.stringify(finalRoutes)) throw new Error('Routes changed between CSP passes');
  verifyCoverage(policy, final);
  const headers = serializedPolicy(client, policy, mode);
  save(verification, { format: 1, state: 'verified', mode, buildId, scriptHashes: policy.scriptHashes, routes, pages: final.pages, passes, headers });
  console.log('CSP build verified: ' + policy.scriptHashes.length + ' hashes; ' + final.pages.length + ' HTML files; ' + headers.candidateBytes + ' header bytes');
} catch (error) {
  save(verification, { state: 'failed', buildId, passes, error: String(error) });
  throw error;
} finally { closeSync(descriptor); unlinkSync(lock); }
