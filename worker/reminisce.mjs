import { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

const clientId = '668026713538-k01pdeb0ijmqmiqqrqra65jme34jua3v.apps.googleusercontent.com';
const robotsDirective = 'noindex, nofollow, noarchive';
const jsonHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': robotsDirective,
};
const reply = (data, status = 200) => Response.json(data, { status, headers: jsonHeaders });
function excludeFromSearch(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Robots-Tag', robotsDirective);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
const validDate = (date) => {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
};
const validPhoto = (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const validLink = (value) => {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try { return ['http:', 'https:'].includes(new URL(value).protocol); }
  catch { return false; }
};
const validLetterContent = (letter) => typeof letter.title === 'string' && letter.title.length <= 200 &&
  typeof letter.text === 'string' && letter.text.length <= 200000 &&
  Array.isArray(letter.links) && letter.links.length <= 50 && letter.links.every(validLink) &&
  Array.isArray(letter.photos) && letter.photos.length <= 100 && letter.photos.every(validPhoto);
const validTimestamp = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

async function authenticate(request, owner) {
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(request.headers.get('Authorization') || '');
  if (!match) return false;
  const token = match[1];
  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?${new URLSearchParams({ access_token: token })}`);
  if (!response.ok) return false;
  const info = await response.json();
  const expires = Number(info.expires_in);
  if (info.aud !== clientId || !Number.isFinite(expires) || expires <= 0) return false;
  const profile = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!profile.ok) return false;
  const user = await profile.json();
  return user.email_verified === true && user.email === owner;
}

async function readJson(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Invalid request');
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 512000) {
      await reader.cancel();
      throw new Error('Request too large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(all));
}

function s3Client(binding) {
  return new S3Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'binding', secretAccessKey: 'binding' },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    requestHandler: { handle: (request) => binding.handle({ ...request }) },
  });
}

async function listDates(s3, Bucket, prefix) {
  let token;
  const dates = [];
  do {
    const result = await s3.send(new ListObjectsV2Command({
      Bucket, Prefix: prefix, ContinuationToken: token,
    }));
    for (const object of result.Contents || []) {
      const date = object.Key.slice('entries/'.length, -'.json'.length);
      if (object.Key === `entries/${date}.json` && validDate(date)) dates.push(date);
    }
    token = result.NextContinuationToken;
  } while (token);
  return dates;
}

async function readLetter(s3, Bucket, id) {
  let result;
  try {
    result = await s3.send(new GetObjectCommand({ Bucket, Key: `entries/letters/${id}.json` }));
  } catch (error) {
    if (error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
  const letter = JSON.parse(await result.Body.transformToString());
  if (!letter || !validLetterContent(letter) || !validTimestamp(letter.createdAt) || !validTimestamp(letter.updatedAt)) {
    throw new Error('Invalid stored letter');
  }
  return { ...letter, id };
}

async function listLetters(s3, Bucket) {
  const ids = [];
  let token;
  do {
    const result = await s3.send(new ListObjectsV2Command({
      Bucket, Prefix: 'entries/letters/', ContinuationToken: token,
    }));
    for (const object of result.Contents || []) {
      const id = object.Key.slice('entries/letters/'.length, -'.json'.length);
      if (validPhoto(id) && object.Key === `entries/letters/${id}.json`) ids.push(id);
    }
    token = result.NextContinuationToken;
  } while (token);
  const letters = [];
  for (let i = 0; i < ids.length; i += 10) {
    const batch = await Promise.all(ids.slice(i, i + 10).map((id) => readLetter(s3, Bucket, id)));
    if (batch.some((letter) => !letter)) throw new Error('Listed letter not found');
    letters.push(...batch.map(({ id, title, createdAt, updatedAt }) => ({ id, title, createdAt, updatedAt })));
  }
  letters.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  return letters;
}

async function entryRequest(request, env) {
  let body;
  try { body = await readJson(request); } catch { return reply({ error: 'Invalid or oversized request' }, 400); }
  if (!body || typeof body !== 'object') return reply({ error: 'Invalid request' }, 400);
  const s3 = s3Client(env.REMINISCE_AWS);
  const Bucket = env.REMINISCE_BUCKET;
  if (body.action === 'letters-list') return reply({ letters: await listLetters(s3, Bucket) });
  if (body.action === 'letter-get' || body.action === 'letter-save') {
    if (!validPhoto(body.id)) return reply({ error: 'Invalid letter' }, 400);
    if (body.action === 'letter-save' && !validLetterContent(body)) return reply({ error: 'Invalid letter content or link' }, 400);
    const existing = await readLetter(s3, Bucket, body.id);
    if (body.action === 'letter-get') return existing ? reply(existing) : reply({ error: 'Letter not found' }, 404);
    const now = new Date().toISOString();
    const letter = { title: body.title, text: body.text, links: body.links, photos: body.photos, createdAt: existing?.createdAt || now, updatedAt: now };
    await s3.send(new PutObjectCommand({
      Bucket, Key: `entries/letters/${body.id}.json`, Body: JSON.stringify(letter),
      ContentType: 'application/json', CacheControl: 'no-store',
    }));
    return reply({ id: body.id, ...letter });
  }
  if (body.action === 'archive') {
    const dates = await listDates(s3, Bucket, 'entries/');
    return reply({ months: [...new Set(dates.map((date) => date.slice(0, 7)))].sort().reverse() });
  }
  if (body.action === 'list') {
    if (typeof body.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month)) {
      return reply({ error: 'Invalid month' }, 400);
    }
    const dates = await listDates(s3, Bucket, `entries/${body.month}-`);
    if (!body.includeEntries) return reply({ dates });
    const entries = await Promise.all(dates.map(async (date) => {
      const result = await s3.send(new GetObjectCommand({ Bucket, Key: `entries/${date}.json` }));
      const entry = JSON.parse(await result.Body.transformToString());
      if (typeof entry.text !== 'string' || !Array.isArray(entry.photos) || !entry.photos.every(validPhoto)) {
        throw new Error('Invalid stored entry');
      }
      return { date, text: entry.text.slice(0, 240), photo: entry.photos[0] || null };
    }));
    return reply({ dates, entries });
  }
  if (!validDate(body.date)) return reply({ error: 'Invalid date' }, 400);
  if (body.action === 'save') {
    if (typeof body.text !== 'string' || body.text.length > 200000 ||
        !Array.isArray(body.photos) || body.photos.length > 100 || !body.photos.every(validPhoto)) {
      return reply({ error: 'Invalid entry' }, 400);
    }
    await s3.send(new PutObjectCommand({
      Bucket, Key: `entries/${body.date}.json`,
      Body: JSON.stringify({ text: body.text, photos: body.photos }),
      ContentType: 'application/json', CacheControl: 'no-store',
    }));
    return reply({ saved: true });
  }
  if (body.action === 'get') {
    let entry;
    try {
      const result = await s3.send(new GetObjectCommand({ Bucket, Key: `entries/${body.date}.json` }));
      entry = JSON.parse(await result.Body.transformToString());
    } catch (error) {
      if (error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404) return reply({ text: '', photos: [] });
      throw error;
    }
    if (typeof entry.text !== 'string' || !Array.isArray(entry.photos) || !entry.photos.every(validPhoto)) {
      throw new Error('Invalid stored entry');
    }
    return reply(entry);
  }
  return reply({ error: 'Invalid action' }, 400);
}

async function photoRequest(request, env, scope, id, letter = false) {
  if (!(letter ? validPhoto(scope) : validDate(scope)) || !validPhoto(id)) return reply({ error: 'Invalid photo' }, 400);
  const prefix = letter ? `letters/${scope}` : scope;
  const url = `https://${env.REMINISCE_BUCKET}.s3.us-east-1.amazonaws.com/photos/${prefix}/${id}`;
  if (request.method === 'PUT') {
    const type = request.headers.get('Content-Type');
    const size = Number(request.headers.get('Content-Length'));
    if (!imageTypes.has(type) || !Number.isSafeInteger(size) || size <= 0 || size > 10 * 1024 * 1024) {
      return reply({ error: 'Invalid photo type or size' }, 400);
    }
    const response = await env.REMINISCE_AWS.fetch(url, {
      method: 'PUT', headers: { 'Content-Type': type }, body: request.body,
    });
    if (!response.ok) throw new Error(`S3 upload failed: ${response.status}`);
    return reply({ uploaded: true });
  }
  if (request.method === 'GET') {
    const response = await env.REMINISCE_AWS.fetch(url);
    if (response.status === 404) return reply({ error: 'Photo not found' }, 404);
    if (!response.ok) throw new Error(`S3 download failed: ${response.status}`);
    const type = response.headers.get('Content-Type');
    if (!imageTypes.has(type)) throw new Error('Invalid stored photo type');
    return new Response(response.body, {
      headers: { ...jsonHeaders, 'Content-Type': type },
    });
  }
  return reply({ error: 'Method not allowed' }, 405);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const api = path === '/reminisce/api';
    const photo = /^\/reminisce\/api\/photos\/([^/]+)\/([^/]+)$/.exec(path);
    const letterPhoto = /^\/reminisce\/api\/letter-photos\/([^/]+)\/([^/]+)$/.exec(path);
    if (!api && !photo && !letterPhoto) {
      if (path === '/reminisce' || path === '/reminisce/index.html') {
        return excludeFromSearch(Response.redirect(`${url.origin}/reminisce/`, 308));
      }
      if (!path.startsWith('/reminisce/')) return new Response('Not found', { status: 404 });
      url.pathname = path.slice('/reminisce'.length);
      return excludeFromSearch(await env.ASSETS.fetch(new Request(url, request)));
    }
    if (!env.REMINISCE_AWS || !env.REMINISCE_BUCKET || !env.REMINISCE_OWNER_EMAIL) {
      return reply({ error: 'Reminisce is not configured' }, 503);
    }
    try {
      if (!await authenticate(request, env.REMINISCE_OWNER_EMAIL)) return reply({ error: 'Sign in with the authorized Google account' }, 401);
      if (api) {
        if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);
        return await entryRequest(request, env);
      }
      return letterPhoto
        ? await photoRequest(request, env, letterPhoto[1], letterPhoto[2], true)
        : await photoRequest(request, env, photo[1], photo[2]);
    } catch (error) {
      console.error('Reminisce request failed:', error.name);
      return reply({ error: 'Unable to complete the request' }, 500);
    }
  },
};
