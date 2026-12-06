import { defineConfig } from 'drizzle-kit';

// `pnpm --filter @jaa/db generate -- --name <what_changed>` works offline: no database is needed.
// Commit the whole migrations folder. A test fails when the schema and the folder drift apart.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
  strict: true,
  verbose: true,
});
