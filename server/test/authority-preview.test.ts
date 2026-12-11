import { expect, test } from "bun:test";
import { previewSignupAuthorized, readAuthorityActivation, readAuthorityPreview } from "../src/authorityPreview";

const signupKey = "a".repeat(64);
const config = {
  approval: "sc06e-fixture",
  frontendOrigin: "https://synthetic-coherence-preview.vercel.app",
  backendOrigin: "https://synthetic-coherence-preview.onrender.com",
  serviceId: "srv-sc06efixture",
  database: "postgresql://coherence_preview_fixture@ep-synthetic.example.neon.tech/coherence_preview_fixture",
};
const db = config.database.replace("@", ":synthetic@") + "?sslmode=verify-full";
const hosted = {
  NODE_ENV: "production",
  COHERENCE_AUTHORITY_PREVIEW: JSON.stringify(config),
  COHERENCE_PREVIEW_SIGNUP_KEY: signupKey,
  CLIENT_ORIGIN: config.frontendOrigin,
  RENDER: "true",
  RENDER_SERVICE_ID: config.serviceId,
  RENDER_EXTERNAL_URL: config.backendOrigin,
  DATABASE_URL: db,
  PG_SESSION_URL: db,
  PGSSL: "true",
  PGSSL_STRICT: "true",
};

test("old experimental flags do not constitute preview approval", () => {
  expect(readAuthorityPreview({ NODE_ENV: "production", COHERENCE_EXPERIMENTAL_AUTHORITY: "1",
    COHERENCE_EXPERIMENTAL_MIGRATION: "1", COHERENCE_PREVIEW_ENABLED: "1", COHERENCE_PREVIEW_MIGRATION: "1" })).toBeNull();
});

test("hosted preview approval binds the provider, both origins and both database connections", () => {
  const preview = readAuthorityPreview(hosted)!;
  expect(preview).toMatchObject({ approval: config.approval, local: false });
  expect(previewSignupAuthorized(preview, signupKey)).toBe(true);
  expect(previewSignupAuthorized(preview, null)).toBe(false);
  expect(previewSignupAuthorized(preview, "b".repeat(64))).toBe(false);
  for (const mismatch of [
    { COHERENCE_PREVIEW_SIGNUP_KEY: "" },
    { RENDER_SERVICE_ID: "srv-different" },
    { RENDER_EXTERNAL_URL: "https://different.onrender.com" },
    { CLIENT_ORIGIN: "https://different.vercel.app" },
    { APP_URL: "https://different.vercel.app" },
    { SINGLE_INSTANCE_LOCK: "off" },
    { DATABASE_URL: "" },
    { PG_SESSION_URL: db.replace("ep-synthetic", "ep-different") },
    { PG_SESSION_URL: db.replace(/fixture\?/, "different?") },
    { PG_SESSION_URL: db.replace("ep-synthetic", "ep-synthetic-pooler") },
    { DATABASE_URL: db.replace(":synthetic", "") },
    { DATABASE_URL: db + "&host=elsewhere.invalid" },
    { PGSSL_STRICT: "false" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    { BUN_TEST: "1" },
  ]) expect(() => readAuthorityPreview({ ...hosted, ...mismatch })).toThrow();
});

test("local preview requires an explicit pair of loopback listeners and native PostgreSQL", () => {
  const local = { approval: config.approval, frontendOrigin: "http://127.0.0.1:4786", backendOrigin: "http://127.0.0.1:4787",
    database: "postgresql://coherence_preview_fixture@127.0.0.1:24982/coherence_preview_fixture" };
  const env = { NODE_ENV: "production", CLIENT_ORIGIN: local.frontendOrigin, PORT: "4787",
    COHERENCE_AUTHORITY_PREVIEW: JSON.stringify(local), COHERENCE_PREVIEW_SIGNUP_KEY: signupKey, DATABASE_URL: local.database };
  expect(readAuthorityPreview(env)).toMatchObject({ approval: config.approval, local: true });
  expect(() => readAuthorityPreview({ ...env, PORT: "4000" })).toThrow();
  expect(() => readAuthorityPreview({ ...env, RENDER: "true" })).toThrow();
  expect(() => readAuthorityPreview({ ...env, PG_SESSION_URL: config.database })).toThrow();
  expect(() => readAuthorityPreview({ ...env, NODE_ENV: "development" })).toThrow();
});

const productionConfig = {
  ...config,
  approval: "sc07b-production-fixture",
  database: "postgresql://neondb_owner@ep-synthetic.example.neon.tech/neondb",
};
const direct = productionConfig.database.replace("@", ":synthetic@");
const pooled = direct.replace("ep-synthetic.", "ep-synthetic-pooler.");
const production = {
  ...hosted,
  COHERENCE_AUTHORITY_PREVIEW: undefined,
  COHERENCE_PREVIEW_SIGNUP_KEY: undefined,
  COHERENCE_AUTHORITY_PRODUCTION: JSON.stringify(productionConfig),
  DATABASE_URL: pooled,
  PG_SESSION_URL: direct,
};

test("production scope and its two operator switches are independent and default off", () => {
  const edit = { COHERENCE_PRODUCTION_AUTHORITY_ENABLED: "1" };
  const migrate = { COHERENCE_PRODUCTION_MIGRATION_ENABLED: "1" };
  expect(readAuthorityActivation({ NODE_ENV: "production", ...edit, ...migrate })).toMatchObject({
    production: null, enabled: false, migration: false,
  });
  expect(readAuthorityActivation({ ...production, COHERENCE_PREVIEW_ENABLED: "1", COHERENCE_PREVIEW_MIGRATION: "1",
    COHERENCE_EXPERIMENTAL_AUTHORITY: "1", COHERENCE_EXPERIMENTAL_MIGRATION: "1", ...migrate })).toEqual({
    preview: null, production: { approval: productionConfig.approval, local: false }, enabled: false, migration: false,
  });
  expect(readAuthorityActivation({ ...production, ...edit, COHERENCE_EXPERIMENTAL_MIGRATION: "1" }))
    .toMatchObject({ enabled: true, migration: false });
  expect(readAuthorityActivation({ ...production, ...edit, ...migrate }))
    .toMatchObject({ enabled: true, migration: true });
});

test("production accepts only the approved Render service, origins and Neon database ownership target", () => {
  expect(readAuthorityActivation({ ...production, DATABASE_URL: direct, PG_SESSION_URL: undefined }).production)
    .toEqual({ approval: productionConfig.approval, local: false });
  for (const mismatch of [
    { COHERENCE_AUTHORITY_PREVIEW: hosted.COHERENCE_AUTHORITY_PREVIEW },
    { NODE_ENV: "test" }, { BUN_TEST: "1" },
    { RENDER: undefined },
    { RENDER_SERVICE_ID: "srv-other" },
    { RENDER_EXTERNAL_URL: "https://other.onrender.com" },
    { CLIENT_ORIGIN: "https://other.vercel.app" },
    { APP_URL: "https://other.vercel.app" },
    { DATABASE_URL: "" },
    { DATABASE_URL: pooled.replace("/neondb", "/other") },
    { DATABASE_URL: direct.replace("neondb_owner", "other_role") },
    { DATABASE_URL: pooled.replace("ep-synthetic", "ep-other") },
    { DATABASE_URL: pooled + "?sslmode=disable" },
    { PG_SESSION_URL: undefined },
    { PG_SESSION_URL: pooled },
    { PG_SESSION_URL: direct.replace("ep-synthetic", "ep-other") },
    { PGSSL_STRICT: "false" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    { SINGLE_INSTANCE_LOCK: "off" },
  ]) expect(() => readAuthorityActivation({ ...production, ...mismatch })).toThrow();
});
