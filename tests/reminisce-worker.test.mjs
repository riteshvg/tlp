import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import worker from '../worker/reminisce.mjs';

const clientId = '668026713538-k01pdeb0ijmqmiqqrqra65jme34jua3v.apps.googleusercontent.com';
let info = { aud: clientId, expires_in: 100 };
let user = { email: 'owner@example.test', email_verified: true };
let storageCalls = 0;
const aws = {
  async fetch(_url, init) {
    storageCalls++;
    if (init?.method === 'PUT') return new Response(null, { status: 200 });
    return new Response('photo', { headers: { 'Content-Type': 'image/png' } });
  },
  async handle() { storageCalls++; throw new Error('Unexpected storage call'); },
};
const env = {
  REMINISCE_BUCKET: 'private-test',
  REMINISCE_OWNER_EMAIL: 'owner@example.test',
  REMINISCE_AWS: aws,
  ASSETS: { fetch: async (request) => new Response(new URL(request.url).pathname) },
};
globalThis.fetch = async (url) => new Response(JSON.stringify(
  String(url).startsWith('https://oauth2.googleapis.com/') ? info : user,
), { headers: { 'Content-Type': 'application/json' } });
const api = (body, authorization = 'Bearer test-token') => new Request('https://thelearningproject.in/reminisce/api', {
  method: 'POST', headers: { Authorization: authorization }, body: JSON.stringify(body),
});

test('serves assets from the Reminisce directory only', async () => {
  const response = await worker.fetch(new Request('https://thelearningproject.in/reminisce/style.css'), env);
  assert.equal(await response.text(), '/style.css');
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');
  const landing = await worker.fetch(new Request('https://thelearningproject.in/reminisce/'), env);
  assert.equal(landing.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');
  const redirect = await worker.fetch(new Request('https://thelearningproject.in/reminisce'), env);
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');
  assert.equal((await worker.fetch(new Request('https://thelearningproject.in/other'), env)).status, 404);
});

test('rejects unauthorized users before any S3 request', async () => {
  storageCalls = 0;
  const unauthorized = await worker.fetch(api({ action: 'list', month: '2026-12' }, ''), env);
  assert.equal(unauthorized.status, 401);
  assert.equal((await worker.fetch(api({ action: 'archive' }, ''), env)).status, 401);
  assert.equal(unauthorized.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');
  user = { email: 'other@example.test', email_verified: true };
  assert.equal((await worker.fetch(api({ action: 'list', month: '2026-12' }), env)).status, 401);
  user = { email: 'owner@example.test', email_verified: false };
  assert.equal((await worker.fetch(api({ action: 'list', month: '2026-12' }), env)).status, 401);
  user.email_verified = true;
  info = { aud: 'wrong-client', expires_in: 100 };
  assert.equal((await worker.fetch(api({ action: 'list', month: '2026-12' }), env)).status, 401);
  info = { aud: clientId, expires_in: 'invalid' };
  assert.equal((await worker.fetch(api({ action: 'list', month: '2026-12' }), env)).status, 401);
  info.expires_in = 100;
  assert.equal(storageCalls, 0);
});

test('archive lists unique populated months across S3 pages without reading entries', async () => {
  const requests = [];
  const pages = [
    ['entries/2021-01-02.json', 'entries/2021-01-03.json', 'entries/2024-12-31.json', 'entries/2024-02-30.json'],
    ['entries/2026-02-02.json', 'entries/2024-12-01.json', 'entries/notes.json', 'entries/2023-01-01.json.bak'],
  ];
  const binding = {
    async handle(request) {
      assert.equal(request.method, 'GET');
      assert.equal(request.query['list-type'], '2');
      assert.equal(request.query.prefix, 'entries/');
      requests.push(request.query['continuation-token']);
      const page = requests.length - 1;
      const content = pages[page].map((key) => `<Contents><Key>${key}</Key></Contents>`).join('');
      const next = page === 0 ? '<IsTruncated>true</IsTruncated><NextContinuationToken>next</NextContinuationToken>' : '<IsTruncated>false</IsTruncated>';
      return { response: { statusCode: 200, headers: {}, body: Readable.from([`<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${content}${next}</ListBucketResult>`]) } };
    },
  };
  const response = await worker.fetch(api({ action: 'archive' }), { ...env, REMINISCE_AWS: binding });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { months: ['2026-02', '2024-12', '2021-01'] });
  assert.deepEqual(requests, [undefined, 'next']);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('validates input and protects photo uploads and downloads', async () => {
  const id = '12345678-1234-4123-8123-123456789abc';
  assert.equal((await worker.fetch(api({ action: 'get', date: '2026-02-30' }), env)).status, 400);
  assert.equal((await worker.fetch(api({ action: 'save', date: '2026-12-21', text: 'x', photos: ['../../other'] }), env)).status, 400);
  const url = `https://thelearningproject.in/reminisce/api/photos/2026-12-21/${id}`;
  assert.equal((await worker.fetch(new Request(url), env)).status, 401);
  const upload = new Request(url, {
    method: 'PUT',
    headers: { Authorization: 'Bearer test-token', 'Content-Type': 'image/png', 'Content-Length': '5' },
    body: 'photo',
  });
  assert.equal((await worker.fetch(upload, env)).status, 200);
  const download = await worker.fetch(new Request(url, { headers: { Authorization: 'Bearer test-token' } }), env);
  assert.equal(await download.text(), 'photo');
  assert.equal(download.headers.get('Cache-Control'), 'no-store');
  assert.equal(download.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');
  const invalid = new Request(url, {
    method: 'PUT', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'image/svg+xml', 'Content-Length': '5' }, body: 'photo',
  });
  assert.equal((await worker.fetch(invalid, env)).status, 400);
});

test('writes, reads and lists dated entries through the federated SDK handler', async () => {
  const entries = new Map();
  const binding = {
    async handle(request) {
      const key = decodeURIComponent(request.path.slice(1));
      if (request.method === 'PUT') {
        entries.set(key, String(request.body));
        return { response: { statusCode: 200, headers: {}, body: Readable.from([]) } };
      }
      if (request.method === 'GET' && request.query?.['list-type']) {
        const content = [...entries.keys()].filter((item) => item.startsWith(request.query.prefix)).map((item) => `<Contents><Key>${item}</Key></Contents>`).join('');
        const body = `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${content}<IsTruncated>false</IsTruncated></ListBucketResult>`;
        return { response: { statusCode: 200, headers: {}, body: Readable.from([body]) } };
      }
      if (request.method === 'GET' && entries.has(key)) {
        return { response: { statusCode: 200, headers: {}, body: Readable.from([entries.get(key)]) } };
      }
      return { response: { statusCode: 404, headers: {}, body: Readable.from(['<Error><Code>NoSuchKey</Code></Error>']) } };
    },
  };
  const localEnv = { ...env, REMINISCE_AWS: binding };
  const id = '12345678-1234-4123-8123-123456789abc';
  const saved = await worker.fetch(api({ action: 'save', date: '2026-12-21', text: '# Memory', photos: [id] }), localEnv);
  assert.equal(saved.status, 200);
  const read = await worker.fetch(api({ action: 'get', date: '2026-12-21' }), localEnv);
  assert.deepEqual(await read.json(), { text: '# Memory', photos: [id] });
  const listed = await worker.fetch(api({ action: 'list', month: '2026-12' }), localEnv);
  assert.deepEqual(await listed.json(), { dates: ['2026-12-21'] });
  const preview = await worker.fetch(api({ action: 'list', month: '2026-12', includeEntries: true }), localEnv);
  assert.deepEqual(await preview.json(), {
    dates: ['2026-12-21'], entries: [{ date: '2026-12-21', text: '# Memory', photo: id }],
  });
  await worker.fetch(api({ action: 'save', date: '2026-12-22', text: 'a'.repeat(300), photos: [] }), localEnv);
  const secondPreview = await worker.fetch(api({ action: 'list', month: '2026-12', includeEntries: true }), localEnv);
  assert.deepEqual((await secondPreview.json()).entries[1], { date: '2026-12-22', text: 'a'.repeat(240), photo: null });
});

test('letters remain owner-only, separate from dated memories, and preserve creation time', async () => {
    const entries = new Map([['entries/2021-01-02.json', JSON.stringify({ text: 'Memory', photos: [] })]]);
    const photos = new Map();
    let calls = 0;
    const binding = {
      async handle(request) {
        calls++;
        const key = decodeURIComponent(request.path.slice(1));
        if (request.method === 'PUT') {
          entries.set(key, String(request.body));
          return { response: { statusCode: 200, headers: {}, body: Readable.from([]) } };
        }
        if (request.method === 'GET' && request.query?.['list-type']) {
          const content = [...entries.keys()].filter((item) => item.startsWith(request.query.prefix)).map((item) => `<Contents><Key>${item}</Key></Contents>`).join('');
          return { response: { statusCode: 200, headers: {}, body: Readable.from([`<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${content}<IsTruncated>false</IsTruncated></ListBucketResult>`]) } };
        }
        if (request.method === 'GET' && entries.has(key)) {
          return { response: { statusCode: 200, headers: {}, body: Readable.from([entries.get(key)]) } };
        }
        return { response: { statusCode: 404, headers: {}, body: Readable.from(['<Error><Code>NoSuchKey</Code></Error>']) } };
      },
      async fetch(url, init) {
        calls++;
        const key = new URL(url).pathname;
        if (init?.method === 'PUT') {
          photos.set(key, await new Response(init.body).text());
          return new Response(null, { status: 200 });
        }
        return photos.has(key) ? new Response(photos.get(key), { headers: { 'Content-Type': 'image/png' } }) : new Response(null, { status: 404 });
      },
    };
    const localEnv = { ...env, REMINISCE_AWS: binding };
    const id = '12345678-1234-4123-8123-123456789abc';
    const photo = '22345678-1234-4123-8123-123456789abc';
    const otherId = '32345678-1234-4123-8123-123456789abc';
    const body = { action: 'letter-save', id, title: 'For you', text: 'A letter', links: ['https://example.test/a'], photos: [photo] };
    assert.equal((await worker.fetch(api(body, ''), localEnv)).status, 401);
    user = { email: 'other@example.test', email_verified: true };
    assert.equal((await worker.fetch(api(body), localEnv)).status, 401);
    user = { email: 'owner@example.test', email_verified: true };
    assert.equal(calls, 0);
    for (const invalid of [
      { ...body, id: '../other' },
      { ...body, links: ['javascript:alert(1)'] },
      { ...body, links: ['https://example.test', 'not a URL'] },
      { ...body, photos: ['../other'] },
      { ...body, title: 'x'.repeat(201) },
    ]) assert.equal((await worker.fetch(api(invalid), localEnv)).status, 400);
    assert.equal(calls, 0);
    assert.equal((await worker.fetch(api({ action: 'letter-get', id }), localEnv)).status, 404);
    const savedResponse = await worker.fetch(api(body), localEnv);
    assert.equal(savedResponse.status, 200);
    assert.equal(savedResponse.headers.get('Cache-Control'), 'no-store');
    assert.equal(savedResponse.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');
    const saved = await savedResponse.json();
    assert.equal(saved.id, id);
    const updated = await (await worker.fetch(api({ ...body, title: 'Updated', text: 'More words' }), localEnv)).json();
    assert.equal(updated.createdAt, saved.createdAt);
    assert.equal(updated.title, 'Updated');
    assert.deepEqual(await (await worker.fetch(api({ action: 'letter-get', id }), localEnv)).json(), updated);
    const listed = await (await worker.fetch(api({ action: 'letters-list' }), localEnv)).json();
    assert.deepEqual(listed.letters, [{ id, title: 'Updated', createdAt: saved.createdAt, updatedAt: updated.updatedAt }]);
    assert.deepEqual(await (await worker.fetch(api({ action: 'archive' }), localEnv)).json(), { months: ['2021-01'] });

    const url = `https://thelearningproject.in/reminisce/api/letter-photos/${id}/${photo}`;
    assert.equal((await worker.fetch(new Request(url), localEnv)).status, 401);
    const upload = new Request(url, { method: 'PUT', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'image/png', 'Content-Length': '5' }, body: 'photo' });
    assert.equal((await worker.fetch(upload, localEnv)).status, 200);
    assert.equal(photos.get(`/photos/letters/${id}/${photo}`), 'photo');
    const download = await worker.fetch(new Request(url, { headers: { Authorization: 'Bearer test-token' } }), localEnv);
    assert.equal(await download.text(), 'photo');
    assert.equal(download.headers.get('Cache-Control'), 'no-store');
    assert.equal(download.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');
    const differentLetter = `https://thelearningproject.in/reminisce/api/letter-photos/${otherId}/${photo}`;
    assert.equal((await worker.fetch(new Request(differentLetter, { headers: { Authorization: 'Bearer test-token' } }), localEnv)).status, 404);
});
