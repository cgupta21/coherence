import { spawn, execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const sanitize = text => text.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[session]').replace(/([?&](?:ticket|token)=)[^\s&"']+/gi, '$1[redacted]').replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[test database URL]').replace(/("password"\s*:\s*")[^"]+/gi, '$1[redacted]');

/** Run each independent file once. Failure never short-circuits later files. */
export async function executeScripts(scripts, options) {
  const { cwd, output, timeoutMs = 90_000 } = options;
  mkdirSync(output, { recursive: true });
  const results = [];
  for (const script of scripts) {
    const started = Date.now(); let log = '', timedOut = false, spawnError = '';
    const child = spawn(script.command || process.execPath, script.args, { cwd: script.cwd || cwd, env: script.env || process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', bytes => { log += bytes.toString(); }); child.stderr.on('data', bytes => { log += bytes.toString(); });
    child.on('error', error => { spawnError = error.message; });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      else child.kill();
    }, timeoutMs);
    const code = await new Promise(resolveExit => child.once('close', resolveExit)); clearTimeout(timer);
    const passedChecks = (log.match(/^\s*✓/gm) || []).length, failedChecks = (log.match(/^\s*✗/gm) || []).length;
    const reportsNamedChecks = script.minimumChecks != null || passedChecks > 0 || failedChecks > 0;
    const incomplete = script.minimumChecks != null && passedChecks + failedChecks < script.minimumChecks;
    const reportedFailure = script.minimumChecks != null && failedChecks > 0;
    const nodePassed = log.match(/(?:ℹ|#)\s+pass\s+(\d+)/), bunPassed = log.match(/\s(\d+) pass\b/);
    const testCases = nodePassed ? { passed: Number(nodePassed[1]), failed: Number(log.match(/(?:ℹ|#)\s+fail\s+(\d+)/)?.[1] || 0), skipped: Number(log.match(/(?:ℹ|#)\s+skipped\s+(\d+)/)?.[1] || 0) } : bunPassed ? { passed: Number(bunPassed[1]), failed: Number(log.match(/\s(\d+) fail\b/)?.[1] || 0), skipped: Number(log.match(/\s(\d+) skip\b/)?.[1] || 0) } : null;
    const result = { name: script.name, args: script.args, exit: code, seconds: (Date.now() - started) / 1000, status: code === 0 && !timedOut && !incomplete && !reportedFailure && !spawnError ? 'passed' : 'failed', timedOut, spawnError, incomplete, reportedFailure, passedChecks: reportsNamedChecks ? passedChecks : null, failedChecks: reportsNamedChecks ? failedChecks : null, testCases, expectCalls: Number(log.match(/(\d+) expect\(\) calls/)?.[1] || 0) || null, assertions: reportsNamedChecks ? 'printed named checks' : 'not enumerated by this program' };
    results.push(result); writeFileSync(resolve(output, script.name.replace(/[^\w.-]/g, '_') + '.txt'), sanitize(log));
    writeFileSync(resolve(output, 'results.json'), JSON.stringify({ results, intended: scripts.length, executed: results.length, unexecuted: scripts.slice(results.length).map(s => s.name), failed: results.filter(r => r.status === 'failed').length }, null, 2));
    console.log(`${result.status.toUpperCase()} ${script.name} (${result.seconds}s; checks ${result.passedChecks ?? 'unreported'}/${result.failedChecks ?? 'unreported'}; exit ${code})`);
    if (result.status === 'failed') console.error(sanitize(log.slice(-3000)));
  }
  return results;
}

async function main() {
  const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '..'), group = process.argv[2];
  const groups = JSON.parse(readFileSync(new URL('./suites.json', import.meta.url), 'utf8'));
  if (!groups[group]) throw new Error('Unknown suite: ' + group);
  const scripts = groups[group].map(command => {
    const args = command.split(' '), file = args.at(-1), source = readFileSync(resolve(cwd, file), 'utf8');
    const count = (source.match(/await check\(/g) || []).length || (source.match(/console\.log\(["'`]\s*✓/g) || []).length;
    return { name: file, args: [resolve(cwd, 'node_modules/tsx/dist/cli.mjs'), ...args.slice(1)], ...(count ? { minimumChecks: count } : {}) };
  });
  const output = resolve(cwd, '../.cache/test-output', `${group}-${Date.now()}-${process.pid}`);
  const results = await executeScripts(scripts, { cwd, output });
  console.log(`Suite ${group}: ${results.filter(r => r.status === 'passed').length}/${scripts.length} programs passed; 0 unexecuted. Results: ${output}`);
  process.exitCode = results.some(r => r.status !== 'passed') ? 1 : 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main().catch(error => { console.error(error); process.exitCode = 1; });
