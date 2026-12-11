import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:net";

export const redact = (text: string, secrets: string[] = []) => secrets.filter(Boolean).reduce((s, value) => s.replaceAll(value, "[redacted]"), text)
  .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[session]")
  .replace(/([?&](?:ticket|token)=)[^\s&"']+/gi, "$1[redacted]")
  .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[test database URL]")
  .replace(/("password"\s*:\s*")[^"]+/gi, '$1[redacted]');

export async function portAvailable(port: number) {
  for (const host of ["127.0.0.1", "::1"]) await new Promise<void>((resolve, reject) => {
    const probe = createServer(); probe.once("error", (error: NodeJS.ErrnoException) => error.code === "EADDRNOTAVAIL" ? resolve() : reject(new Error(`Test port ${host}:${port} unavailable (${error.code}); no existing server was stopped`)));
    probe.listen({ host, port, exclusive: true }, () => probe.close(error => error ? reject(error) : resolve()));
  });
}

export class TestProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly exited: Promise<void>;
  stdout = "";
  stderr = "";
  exit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  expectedExit = false;
  error = "";
  constructor(readonly name: string, command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, readonly secrets: string[] = []) {
    this.child = spawn(command, args, { ...options, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8").on("data", data => { this.stdout = (this.stdout + String(data)).slice(-256_000); });
    this.child.stderr.setEncoding("utf8").on("data", data => { this.stderr = (this.stderr + String(data)).slice(-256_000); });
    this.child.on("error", error => { this.error = error.message; });
    this.exited = new Promise(resolve => this.child.once("close", (code, signal) => { this.exit = { code, signal }; resolve(); }));
  }
  check() {
    if (this.error || (this.exit && !this.expectedExit)) throw new Error(`${this.name} unexpectedly exited: ${JSON.stringify(this.exit)} ${this.error}\n${redact(this.stderr.slice(-3000), this.secrets)}`);
  }
  async ready(url: string, banner: string, timeoutMs = 120_000) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      this.check();
      if (this.stdout.includes(banner)) try { const r = await fetch(url, { signal: AbortSignal.timeout(1000) }); if (r.ok) { this.check(); return; } } catch { /* bounded startup probe */ }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`${this.name} readiness deadline (${timeoutMs}ms): ${redact(this.stderr.slice(-3000), this.secrets)}`);
  }
  async stop({ direct = false } = {}) {
    this.expectedExit = true;
    if (this.exit) return;
    if (process.platform === "win32" && this.child.pid && !direct) {
      await new Promise<void>((resolve, reject) => execFile("taskkill.exe", ["/PID", String(this.child.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, error => {
        if (error && this.child.exitCode === null && this.child.signalCode === null) reject(error); else resolve();
      }));
    } else this.child.kill();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.exited, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${this.name} failed to stop`)), 5000); })]);
    } finally { if (timer) clearTimeout(timer); }
  }
  diagnostic() { return { name: this.name, pid: this.child.pid, exit: this.exit, error: this.error, stdout: redact(this.stdout, this.secrets), stderr: redact(this.stderr, this.secrets) }; }
}
