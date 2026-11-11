import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jwtSecretProblem, resolveJwtSecret, encodedBits, REQUIRED_SECRET_BITS } from "../src/secret";

const good = randomBytes(32).toString("hex");
const prod = (env: Record<string, string | undefined>) =>
  resolveJwtSecret(env, { isTest: false, isProduction: true, devSecretFile: join(tmpdir(), "never-used") });

describe("JWT secret validation", () => {
  test("rejects empty, missing and whitespace secrets", () => {
    expect(jwtSecretProblem(undefined)).not.toBeNull();
    expect(jwtSecretProblem("")).not.toBeNull();
    expect(jwtSecretProblem("   ")).not.toBeNull();
  });

  test("rejects the .env.example placeholder and known defaults", () => {
    for (const s of [
      "change-me-to-a-long-random-string",
      "dev-only-insecure-secret",
      "test-only-insecure-secret",
      "your-secret-here-your-secret-here-1234",
    ]) {
      expect(jwtSecretProblem(s)).not.toBeNull();
    }
  });

  test("rejects short and predictable strings", () => {
    expect(jwtSecretProblem("abc123")).not.toBeNull();
    expect(jwtSecretProblem("a".repeat(64))).not.toBeNull();
    expect(jwtSecretProblem("abababababababababababababababababab")).not.toBeNull();
    expect(jwtSecretProblem("0123456789012345678901234567890123456789")).not.toBeNull();
    expect(jwtSecretProblem("0123456789".repeat(7))).toMatch(/repeating/);
    expect(jwtSecretProblem("ab".repeat(40))).not.toBeNull();
  });

  test("the documented requirement is real: 256 bits means 64 hex or 43 base64 characters", () => {
    expect(REQUIRED_SECRET_BITS).toBe(256);
    expect(encodedBits("a".repeat(64))).toBe(256);
    expect(encodedBits("Zz".repeat(21) + "Z")).toBe(258); // base64 alphabet: 6 bits/char
    expect(encodedBits("A".repeat(43))).toBe(172); // only hex characters, so counted conservatively as hex
    // one character short of 256 bits is refused with an explicit size message
    const hex63 = randomBytes(32).toString("hex").slice(0, 63);
    expect(jwtSecretProblem(hex63)).toMatch(/252 bits.*256 are required/);
    const b64_42 = randomBytes(32).toString("base64url").slice(0, 42);
    expect(jwtSecretProblem(b64_42)).toMatch(/252 bits/);
    // exactly 256 bits of random hex and 32 random bytes as base64url are accepted
    expect(jwtSecretProblem(randomBytes(32).toString("hex"))).toBeNull();
    expect(jwtSecretProblem(randomBytes(32).toString("base64url"))).toBeNull();
  });

  test("free-form text is refused however long: randomness cannot be verified from prose", () => {
    expect(jwtSecretProblem("correct horse battery staple correct horse battery staple correct")).toMatch(/generated hex or base64/);
    expect(jwtSecretProblem("a-very-long-passphrase!!-with-symbols-and-more-than-sixty-four-characters-in-it")).toMatch(/generated hex or base64/);
  });

  test("honest limits: a well-formed but human-chosen value cannot be told apart from a random one", () => {
    // This documents what the check CANNOT do. It is accepted because it has the right size and
    // format; real protection comes from generating secrets with a CSPRNG (see secret.ts).
    const handTyped = "8f3a1c9e5b7d2046a8c1e3f5b7d9021346587a9bcde0f12345678abcdef09123";
    expect(jwtSecretProblem(handTyped)).toBeNull();
  });

  test("accepts random 256-bit secrets (hex and base64url, also with base64 padding characters)", () => {
    expect(jwtSecretProblem(good)).toBeNull();
    expect(jwtSecretProblem(randomBytes(32).toString("base64url"))).toBeNull();
    expect(jwtSecretProblem(randomBytes(32).toString("base64"))).toBeNull();
    expect(jwtSecretProblem(randomBytes(64).toString("hex"))).toBeNull();
  });

  test("production refuses to start without a strong secret", () => {
    expect(() => prod({})).toThrow(/required in production/);
    expect(() => prod({ JWT_SECRET: "" })).toThrow();
    expect(() => prod({ JWT_SECRET: "change-me-to-a-long-random-string" })).toThrow(/placeholder/);
    expect(() => prod({ JWT_SECRET: "dev-only-insecure-secret" })).toThrow();
    expect(() => prod({ JWT_SECRET: "short" })).toThrow(/256/);
    expect(prod({ JWT_SECRET: good })).toBe(good);
  });

  test("development validates a configured secret but generates (and reuses) one when unset", () => {
    const file = join(mkdtempSync(join(tmpdir(), "jwt-")), "data", ".jwt-secret");
    const dev = (env: Record<string, string | undefined>) =>
      resolveJwtSecret(env, { isTest: false, isProduction: false, devSecretFile: file });
    expect(() => dev({ JWT_SECRET: "change-me-to-a-long-random-string" })).toThrow();
    const first = dev({});
    expect(jwtSecretProblem(first)).toBeNull();
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8").trim()).toBe(first);
    expect(dev({})).toBe(first);
  });

  test("test mode never uses a fixed string", () => {
    const a = resolveJwtSecret({}, { isTest: true, isProduction: false, devSecretFile: "x" });
    const b = resolveJwtSecret({}, { isTest: true, isProduction: false, devSecretFile: "x" });
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(32);
  });
});
