import { defineConfig } from 'vitest/config';

process.loadEnvFile('.env');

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
