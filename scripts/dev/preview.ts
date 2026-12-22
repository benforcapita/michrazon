// Local website preview: `pnpm dev:local` -> http://localhost:3210
//
// Runs the real signup, confirm, preferences and unsubscribe flows against a
// throwaway embedded Postgres. Mail is printed to this terminal and never
// sent, and no production credential is passed to the site. Ctrl+C deletes
// the database.

import { spawn } from 'node:child_process';
import { startTestDb } from '@michrazon/db/testing';

const PORT = process.env['PORT'] ?? '3210';
const tdb = await startTestDb();
const site = spawn(
  'pnpm',
  ['--filter', '@michrazon/web', 'exec', 'next', 'dev', '-H', '127.0.0.1', '-p', PORT],
  {
    stdio: 'inherit',
    env: {
      PATH: process.env['PATH'],
      HOME: process.env['HOME'],
      NODE_ENV: 'development',
      NEXT_TELEMETRY_DISABLED: '1',
      MAIL_TRANSPORT: 'console',
      APP_BASE_URL: `http://localhost:${PORT}`,
      DB_URL_WEB: tdb.connectionString,
      TOKEN_HMAC_SECRET: 'local-preview-only',
    },
  },
);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => site.kill(signal));
site.on('exit', async (code) => {
  await tdb.stop();
  process.exit(code ?? 0);
});
