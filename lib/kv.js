const { neon } = require('@neondatabase/serverless');

let sqlClient;
let schemaReady;

function getSql() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Neon database not configured. Add DATABASE_URL from your Neon project.');
  }
  if (!sqlClient) sqlClient = neon(process.env.DATABASE_URL);
  return sqlClient;
}

async function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const sql = getSql();
      await sql`
        CREATE TABLE IF NOT EXISTS iron_log_kv (
          key TEXT PRIMARY KEY,
          value JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
}

async function kvGet(key) {
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT value FROM iron_log_kv WHERE key = ${key} LIMIT 1`;
  return rows.length ? rows[0].value : null;
}

async function kvSet(key, value) {
  await ensureSchema();
  const sql = getSql();
  await sql`
    INSERT INTO iron_log_kv (key, value, updated_at)
    VALUES (${key}, ${JSON.stringify(value)}::jsonb, NOW())
    ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value, updated_at = NOW()
  `;
  return true;
}

async function kvDelete(key) {
  await ensureSchema();
  const sql = getSql();
  await sql`DELETE FROM iron_log_kv WHERE key = ${key}`;
}

async function kvGetPrefix(prefix) {
  await ensureSchema();
  const sql = getSql();
  return sql`
    SELECT key, value FROM iron_log_kv
    WHERE key LIKE ${`${prefix}%`}
    ORDER BY key
  `;
}

module.exports = { kvGet, kvSet, kvDelete, kvGetPrefix };
