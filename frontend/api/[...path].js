const SKIP_REQUEST_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'origin',
  'referer',
  'transfer-encoding',
  'upgrade',
  'accept-encoding'
])

const SKIP_RESPONSE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'transfer-encoding',
  'upgrade'
])

function requestBody(req) {
  if (['GET', 'HEAD'].includes(req.method)) return undefined
  if (typeof req.body === 'string') return req.body
  if (Buffer.isBuffer(req.body)) return req.body
  if (req.body === undefined || req.body === null) return ''
  return JSON.stringify(req.body)
}

/**
 * Public /api proxy for Vercel Services.
 *
 * The browser calls this function on the deployment origin. The function calls
 * the internal Express service through the BACKEND_URL service binding, so the
 * backend does not need a public rewrite or CORS allowlist on Vercel.
 */
export default async function handler(req, res) {
  const backendUrl = process.env.BACKEND_URL
  if (!backendUrl) {
    return res.status(500).json({ error: 'backend_binding_missing' })
  }

  try {
    const target = new URL(req.url || '/', backendUrl)
    const headers = {}

    for (const [name, value] of Object.entries(req.headers || {})) {
      if (value === undefined || value === null) continue
      const key = name.toLowerCase()
      if (SKIP_REQUEST_HEADERS.has(key) || key.startsWith('x-vercel-')) continue
      headers[name] = Array.isArray(value) ? value.join(', ') : String(value)
    }

    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body: requestBody(req)
    })

    res.status(upstream.status)
    upstream.headers.forEach((value, key) => {
      if (!SKIP_RESPONSE_HEADERS.has(key)) res.setHeader(key, value)
    })

    return res.send(Buffer.from(await upstream.arrayBuffer()))
  } catch (error) {
    return res.status(502).json({
      error: 'backend_unavailable',
      message: error?.message || 'The API service could not be reached.'
    })
  }
}
