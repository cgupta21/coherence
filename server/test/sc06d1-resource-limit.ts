import { dlopen, FFIType, ptr } from "bun:ffi";

/** Constrain only the local test authority. The browser and SQL observer run outside this job. */
export function limitTestAuthority() {
  if (process.platform !== "win32" || process.arch !== "x64" || process.env.NODE_ENV !== "test" ||
      process.env.SC06D1_CONSTRAINED !== "1") throw new Error("Expected the Windows x64 constrained test fixture");
  const { ptr: pointer, u32, i32 } = FFIType;
  const { symbols: win } = dlopen("kernel32.dll", {
    CreateJobObjectW: { args: [pointer, pointer], returns: pointer },
    GetActiveProcessorCount: { args: [FFIType.u16], returns: u32 },
    SetInformationJobObject: { args: [pointer, u32, pointer, u32], returns: i32 },
    QueryInformationJobObject: { args: [pointer, u32, pointer, u32, pointer], returns: i32 },
    OpenProcess: { args: [u32, i32, u32], returns: pointer },
    AssignProcessToJobObject: { args: [pointer, pointer], returns: i32 },
    CloseHandle: { args: [pointer], returns: i32 },
    GetLastError: { args: [], returns: u32 },
  });
  const check = (ok: unknown, action: string) => {
    if (!ok) throw new Error(action + " failed with Windows error " + win.GetLastError());
  };
  const logicalProcessors = win.GetActiveProcessorCount(0xffff);
  const cpuRate = Math.round(10000 * 0.1 / logicalProcessors);
  const processCommitBytes = 512 * 1024 ** 2;
  // CPU rate units are 1/100 of a percent of this machine's aggregate CPU.
  const cpu = new Uint32Array([0x1 | 0x4, cpuRate]); // ENABLE | HARD_CAP
  const limits = Buffer.alloc(144); // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION
  limits.writeUInt32LE(0x100, 16); // JOB_OBJECT_LIMIT_PROCESS_MEMORY
  limits.writeBigUInt64LE(BigInt(processCommitBytes), 112);
  const job = win.CreateJobObjectW(null, null);
  check(job, "CreateJobObject");
  const proc = win.OpenProcess(0x100 | 0x1, 0, process.pid); // SET_QUOTA | TERMINATE required for assignment
  check(proc, "OpenProcess");
  try {
    check(win.SetInformationJobObject(job, 9, ptr(limits), limits.length), "Set job memory limit");
    check(win.SetInformationJobObject(job, 15, ptr(cpu), cpu.byteLength), "Set hard CPU rate");
    check(win.AssignProcessToJobObject(job, proc), "Assign test authority to job");
    cpu.fill(0);
    limits.fill(0);
    check(win.QueryInformationJobObject(job, 15, ptr(cpu), cpu.byteLength, null), "Read back CPU rate");
    check(win.QueryInformationJobObject(job, 9, ptr(limits), limits.length, null), "Read back memory limit");
    if (cpu[0] !== 5 || cpu[1] !== cpuRate || !(limits.readUInt32LE(16) & 0x100) ||
        Number(limits.readBigUInt64LE(112)) !== processCommitBytes) throw new Error("Resource limits did not take effect");
  } finally { win.CloseHandle(proc); }
  // Keep the job handle for the lifetime of the test process and sample peak committed bytes.
  return { limits: { logicalProcessors, cpuRate, equivalentCores: logicalProcessors * cpuRate / 10000, processCommitBytes },
    peakCommitBytes() {
      check(win.QueryInformationJobObject(job, 9, ptr(limits), limits.length, null), "Read job peak");
      return Number(limits.readBigUInt64LE(128));
    } };
}
