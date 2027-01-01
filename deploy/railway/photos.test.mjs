import assert from 'node:assert/strict'
import test from 'node:test'
import { openPhotos } from './photos.mjs'

const config = {
  bucket: 'test-zest-bucket', endpoint: 'https://t3.storageapi.dev', region: 'auto',
  accessKeyId: 'fixture-id', secretAccessKey: 'fixture-secret'
}
const id = 'abcd1234-4321-42af-8301-203040506070'
const base = 'https://test-zest-bucket.t3.storageapi.dev/'
const sealed = Buffer.from([255, 0, 18, 29, 41, 240])
const storageError = {message: 'STORAGE'}

test('signed virtual-host object requests use only the opaque ID and supplied bytes', async () => {
  const requests = []
  const photos = openPhotos({...config, endpoint: config.endpoint + '/', fetcher: async req => {
    requests.push(req)
    if (req.method === 'GET') return new Response(sealed, {headers: {'Content-Length': String(sealed.length)}})
    return new Response(null, {status: req.method === 'PUT' ? 200 : 204})
  }})
  await photos.put(id, sealed)
  const bytes = await photos.get(id)
  assert.ok(Buffer.isBuffer(bytes))
  assert.deepEqual(bytes, sealed)
  await photos.remove(id)
  assert.deepEqual(requests.map(r => r.method), ['PUT', 'GET', 'DELETE'])
  for (const req of requests) {
    assert.equal(req.url, base + 'v1/' + id + '.bin')
    assert.equal(req.redirect, 'error')
    assert.equal(req.cache, 'no-store')
    assert.ok(req.signal instanceof AbortSignal)
    assert.match(req.headers.get('Authorization'), /^AWS4-HMAC-SHA256 Credential=fixture-id\/\d{8}\/auto\/s3\/aws4_request, /)
    assert.ok(!req.headers.get('Authorization').includes(config.secretAccessKey))
    assert.equal(req.headers.get('x-amz-acl'), null)
  }
  assert.equal(requests[0].headers.get('content-type'), 'application/octet-stream')
  assert.deepEqual(Buffer.from(await requests[0].arrayBuffer()), sealed)
})

test('readiness uses only a signed 8-second zero-key list request', async t => {
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  const timers = t.mock.method(AbortSignal, 'timeout', timeout)
  const requests = []
  let cancelled = false
  const photos = openPhotos({...config, fetcher: async req => {
    requests.push(req)
    return new Response(new ReadableStream({cancel() { cancelled = true }}))
  }})
  await photos.probe()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].method, 'GET')
  assert.equal(requests[0].url, base + '?list-type=2&max-keys=0')
  assert.ok(requests[0].headers.has('Authorization'))
  assert.equal(timers.mock.calls[0].arguments[0], 8000)
  assert.equal(cancelled, true)
})

test('only an object GET returning 404 is MISSING, with no retries or upstream detail', async () => {
  let calls = 0
  for (const status of [301, 403, 404, 429, 500, 503]) {
    const photos = openPhotos({...config, fetcher: async () => {
      calls++
      return new Response('private error detail', {status})
    }})
    await assert.rejects(photos.get(id), status === 404 ? {message: 'MISSING'} : storageError)
    await assert.rejects(photos.probe(), {...storageError, httpStatus: status})
    await assert.rejects(photos.put(id, sealed), storageError)
    await assert.rejects(photos.remove(id), storageError)
  }
  assert.equal(calls, 24)
  const offline = openPhotos({...config, fetcher: async () => { throw Error('MISSING') }})
  await assert.rejects(offline.get(id), storageError)
})

test('reject untrusted configuration, malformed IDs and oversized uploads before signing', async () => {
  let calls = 0
  const options = {...config, fetcher: async () => { calls++ }}
  for (const invalid of [{bucket: 'a.b.c'}, {bucket: 'path/other'}, {bucket: 'user@other.test'},
    {endpoint: 'https://t3.storageapi.dev.example.com/'}, {endpoint: 'http://t3.storageapi.dev'},
    {accessKeyId: ''}, {secretAccessKey: undefined}, {region: 'us-east-1'}]) {
    assert.throws(() => openPhotos({...options, ...invalid}), storageError)
  }
  const photos = openPhotos(options)
  for (const key of [null, '', '../' + id, id + '.bin', id.toUpperCase(), id + '?token']) {
    await assert.rejects(photos.get(key), storageError)
    await assert.rejects(photos.remove(key), storageError)
    await assert.rejects(photos.put(key, sealed), storageError)
  }
  for (const bytes of [null, 'photo', Buffer.alloc(0), Buffer.alloc(1_400_001)]) {
    await assert.rejects(photos.put(id, bytes), storageError)
  }
  assert.equal(calls, 0)
})

test('downloads bound actual bytes even with a missing, false or oversized length', async () => {
  const max = Buffer.alloc(1_400_000, 5)
  const download = response => openPhotos({...config, fetcher: async () => response}).get(id)
  assert.deepEqual(await download(new Response(max)), max)
  const broken = new ReadableStream({start(c) { c.error(Error('private stream detail')) }})
  const tooLarge = new ReadableStream({start(c) { c.enqueue(max); c.enqueue(sealed); c.close() }})
  for (const reply of [
    new Response(tooLarge), new Response(broken), new Response(null),
    new Response(sealed, {status: 206}),
    new Response(sealed, {headers: {'content-length': '70'}}),
    new Response(sealed, {headers: {'content-length': '1400001'}})
  ]) await assert.rejects(download(reply), storageError)
})
