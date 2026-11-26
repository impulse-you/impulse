// Drizzle: the schema lives in src/db/schema.ts; versioned SQL migrations in
// drizzle/. Apply them with `npm run db:migrate`; never `drizzle-kit push`.
import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL! },
})
