const BASE = process.env.KV_REST_API_URL;
const TOKEN = process.env.KV_REST_API_TOKEN;

function assertConfigured() {
  if (!BASE || !TOKEN) {
    throw new Error(
      'KV not configured. Add Vercel KV (Storage tab) to this project so KV_REST_API_URL and KV_REST_API_TOKEN exist.'
    );
  }
}

async function kvGet(key) {
  assertConfigured();
  const r = await fetch(`${BASE}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  if (!r.ok) throw new Error(`KV get failed: ${await r.text()}`);
  const data = await r.json();
  if (data.result == null) return null;
  try {
    return JSON.parse(data.result);
  } catch {
    return data.result;
  }
}

async function kvSet(key, value) {
  assertConfigured();
  const r = await fetch(`${BASE}/set/${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'text/plain' },
    body: JSON.stringify(value),
  });
  if (!r.ok) throw new Error(`KV set failed: ${await r.text()}`);
  return true;
}

module.exports = { kvGet, kvSet };
