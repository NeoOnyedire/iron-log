const { kvGet, kvSet } = require('./kv');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';

async function getTokens() {
  return await kvGet('google_tokens');
}

async function saveTokens(t) {
  return await kvSet('google_tokens', t);
}

async function refreshAccessToken(refresh_token) {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET,
    refresh_token,
    grant_type: 'refresh_token',
  });
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (!r.ok) throw new Error(`Failed to refresh Google token: ${await r.text()}`);
  return r.json();
}

async function getValidAccessToken() {
  const tokens = await getTokens();
  if (!tokens || !tokens.refresh_token) return null;
  const now = Date.now();
  if (tokens.access_token && tokens.expiry_date && now < tokens.expiry_date - 60000) {
    return tokens.access_token;
  }
  const refreshed = await refreshAccessToken(tokens.refresh_token);
  const updated = {
    access_token: refreshed.access_token,
    refresh_token: tokens.refresh_token,
    expiry_date: Date.now() + refreshed.expires_in * 1000,
  };
  await saveTokens(updated);
  return updated.access_token;
}

async function listEvents(accessToken, timeMin, timeMax) {
  const url =
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?` +
    new URLSearchParams({ timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: '50' });
  const r = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!r.ok) throw new Error(`Failed to list events: ${await r.text()}`);
  const data = await r.json();
  return data.items || [];
}

async function patchEvent(accessToken, eventId, patch) {
  const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}`;
  const r = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!r.ok) throw new Error(`Failed to patch event: ${await r.text()}`);
  return r.json();
}

module.exports = { getValidAccessToken, listEvents, patchEvent, saveTokens, getTokens };
