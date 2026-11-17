// Bun loads the developer's .env before running tests. Override it before any
// application imports so tests never write to the developer's database or use
// production-sized rate limits. Individual server tests can still override
// these defaults in their subprocess environment.
process.env.NODE_ENV = "test";
process.env.TEST_DATABASE_URL = "";
process.env.PGLITE_DATA_DIR = "memory://";
process.env.AUTH_RATE_LIMIT_MAX = "1000";
process.env.DOC_CREATE_RATE_LIMIT_MAX = "1000";
process.env.UPLOAD_RATE_LIMIT_MAX = "1000";
