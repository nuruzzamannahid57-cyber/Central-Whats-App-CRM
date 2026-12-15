// Runs before every test file. Environment MUST be set before any app module
// (config.js) is imported — static imports in test files evaluate after this.
process.env.NODE_ENV = 'test';
// Dedicated port so the test suite never collides with a running dev stack.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5449/crm_test';
process.env.QUEUE_DRIVER = 'memory';
process.env.REDIS_URL = '';
process.env.RATE_LIMIT_DISABLED = '1';
process.env.JWT_SECRET = 'test-access-secret-0123456789abcdef0123456789';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-0123456789abcdef012345678';
process.env.WA_APP_SECRET = 'test-app-secret';
process.env.WA_VERIFY_TOKEN = 'test-verify-token';
process.env.MEDIA_DIR = './.tmp-media';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
