import { defineConfig } from 'vitest/config';

// Local dev loads .env for its DATABASE_URL etc. A fresh clone running only
// `npm run test:isolated` has no .env — that script exports the isolated DB's env vars
// directly into the shell, and those already-set vars take precedence over anything a .env
// file would provide, so a missing file here is fine and must not be fatal.
try {
  process.loadEnvFile('.env');
} catch {
  // No .env present — fine when env vars were already supplied by the caller (test:isolated, CI).
}

export default defineConfig({
  test: {
    environment: 'node',
    // These are integration tests against one real, shared Postgres instance — several files
    // read/write the same seeded orders (1080, 1043, ...). Running test files in parallel
    // lets one file's mutation land between another file's own read-diff-write sequence,
    // producing rare cross-file races (e.g. a concurrent stale-preview scenario tripping an
    // unrelated policy_blocked test). Sequential file execution trades some wall-clock time
    // for a suite that passes the same way every time, which matters more here than speed.
    fileParallelism: false,
  },
});
