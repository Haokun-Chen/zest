// Railway's private S3-compatible bucket. The caller owns encryption and UUIDs.
// Object names carry no diary data and credentials never appear in a URL.
import { AwsClient } from 'aws4fetch'

const maxBytes = 1_400_000
const missing = Symbol('missing')

function requireStorage(condition) {
  if (!condition) throw Error('STORAGE')
}

function key(id) {
  requireStorage(typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
  return 'v1/' + id + '.bin'
}

async function readObject(response) {
  const length = response.headers.get('content-length')
  if (length !== null) requireStorage(/^\d+$/.test(length) && Number(length) <= maxBytes)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    requireStorage(size <= maxBytes)
    chunks.push(chunk)
  }
  requireStorage(size > 0 && (length === null || Number(length) === size))
  return Buffer.concat(chunks, size)
}

export function openPhotos(options) {
  const {bucket, endpoint, region, accessKeyId, secretAccessKey, fetcher = fetch} = options ?? {}
  // Restrict credential use to the Railway endpoint and one DNS-safe bucket.
  requireStorage(typeof bucket === 'string' && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))
  requireStorage(endpoint === 'https://t3.storageapi.dev' || endpoint === 'https://t3.storageapi.dev/')
  requireStorage(region === 'auto' && typeof fetcher === 'function')
  requireStorage([accessKeyId, secretAccessKey].every(s => typeof s === 'string' && /^\S+$/.test(s)))
  const base = 'https://' + bucket + '.t3.storageapi.dev/'
  const client = new AwsClient({accessKeyId, secretAccessKey, region, service: 's3', retries: 0})

  async function request(method, path, body) {
    const probe = path.startsWith('?')
    let response
    try {
      const signed = await client.sign(base + path, {
        method, body, headers: body && {'Content-Type': 'application/octet-stream'},
        signal: AbortSignal.timeout(probe ? 8000 : 15000),
        redirect: 'error', credentials: 'omit', cache: 'no-store'
      })
      response = await fetcher(signed)
      if (!probe && method === 'GET' && response.status === 404) throw missing
      requireStorage(response.status === 200 || (method === 'DELETE' && response.status === 204))
      if (!probe && method === 'GET') return await readObject(response)
    } catch (e) {
      const failure = Error(e === missing ? 'MISSING' : 'STORAGE')
      if (probe && Number.isInteger(response?.status)) failure.httpStatus = response.status
      throw failure
    } finally {
      // Discard unused success/error bodies, including the zero-key readiness probe.
      if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {})
    }
  }

  return {
    // ListObjectsV2 is documented on Railway. Request no keys and read no listing.
    probe() { return request('GET', '?list-type=2&max-keys=0') },
    async get(id) { return request('GET', key(id)) },
    async put(id, bytes) {
      requireStorage(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= maxBytes)
      return request('PUT', key(id), Buffer.from(bytes))
    },
    async remove(id) { return request('DELETE', key(id)) }
  }
}
