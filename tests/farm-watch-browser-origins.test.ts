import { createPrivateHandler } from '../supabase/functions/farm-watch-private/handler.ts'
import { createMapPinsHandler } from '../supabase/functions/farm-watch-map-pins/handler.ts'
import { createPinPhotosHandler } from '../supabase/functions/farm-watch-pin-photos/handler.ts'
import { createHomeGalleryUploadsHandler } from '../supabase/functions/farm-watch-gallery-uploads/handler.ts'

import { FARM_WATCH_GITHUB_OIDC_AUDIENCE } from '../supabase/functions/_shared/github-actions-oidc.ts'

const production = ['https://pmicka.com', 'https://www.pmicka.com', 'https://wmwfarm.com']
const allowed = [...production, 'http://localhost:8000', 'http://127.0.0.1:8000']
const rejected = [
  'https://example.com', 'http://wmwfarm.com', 'https://www.wmwfarm.com',
  'https://wmwfarm.com.example.com', 'https://example-wmwfarm.com', 'https://wmwfarm.com:8443',
  'null', 'https://wmwfarm.com, https://pmicka.com', 'https://wmwfarm.com https://pmicka.com',
  'https://wmwfarm.com/', 'http://localhost:8001',
]
const api = 'https://supabase.test'
const oidcIssuer = 'https://token.actions.githubusercontent.com'
const property = 'origin-fixture'
const pin = '11111111-1111-1111-1111-111111111111'
const user = { id: '22222222-2222-2222-2222-222222222222', aud: 'authenticated', role: 'authenticated' }
const roles = ['owner', 'admin', 'viewer']
const stamp = new Date().toISOString()
const cached = { fixture: true }
type Handler = (request: Request) => Response | Promise<Response>
const unexpected = () => { throw new Error('Unexpected fixture dependency') }

function equal(actual: unknown, expected: unknown, label: string) {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, got ${actual}`)
}

function request(origin: string | undefined, method: string, query = '', token?: string, body?: string, requestedMethod = 'GET', contentType = 'application/json') {
  const headers = new Headers()
  if (origin !== undefined) headers.set('origin', origin)
  if (token) headers.set('authorization', `Bearer ${token}`)
  if (body !== undefined) headers.set('content-type', contentType)
  if (method === 'OPTIONS') {
    headers.set('access-control-request-method', requestedMethod)
    headers.set('access-control-request-headers', 'authorization, apikey')
  }
  return new Request(`https://edge.test/?${query}`, { method, headers, body })
}

const landContext = {
  context_version: 6,
  elevation: { method: 'geometry_clipped_raster_statistics', min_ft: 1, max_ft: 2 },
  terrain_surface: {
    slope: { method: 'geometry_clipped_slope_raster_function', bands: [] },
    aspect: { method: 'geometry_clipped_aspect_raster_function', sectors: [] },
    elevation_bands: { method: 'geometry_clipped_elevation_remap', bands: [] },
  },
  canopy: { method: 'geometry_clipped_nlcd_tcc_2025_histogram', year: 2025, mean_percent: 1, bands: [] },
  source_status: { canopy_science: 'unavailable', canopy_science_se: 'unavailable' },
  physical_synthesis: { method: 'cross_layer_physical_synthesis_v1', status: 'available', soil_units: [], geology_units: [] },
}

async function scheduledOidcFixture() {
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]) }
  const key = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])
  const jwk = { ...await crypto.subtle.exportKey('jwk', key.publicKey), kid: 'fixture' }
  const encoder = new TextEncoder()
  const encode = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const header = encode(encoder.encode(JSON.stringify({ alg: 'RS256', kid: jwk.kid })))
  const claims = encode(encoder.encode(JSON.stringify({
    iss: oidcIssuer, aud: FARM_WATCH_GITHUB_OIDC_AUDIENCE, exp: Math.floor(Date.now() / 1000) + 300,
    repository: 'pmicka/Cadastory', repository_id: '1359671390',
    repository_owner: 'pmicka', repository_owner_id: '30001949',
    actor: 'pmicka', actor_id: '30001949', ref: 'refs/heads/main',
    workflow_ref: 'pmicka/Cadastory/.github/workflows/farm-watch-neutral-primitives.yml@refs/heads/main',
    event_name: 'schedule',
  })))
  const payload = header + '.' + claims
  const signature = await crypto.subtle.sign(algorithm.name, key.privateKey, encoder.encode(payload))
  return { jwk, token: payload + '.' + encode(new Uint8Array(signature)) }
}

Deno.test('Farm Watch browser origin, session and worker compatibility', async (t) => {
  const calls: string[] = []
  const oidc = await scheduledOidcFixture()
  let account = 'owner'
  const originalFetch = globalThis.fetch
  const originalServe = Deno.serve
  const env = { SUPABASE_URL: api, SUPABASE_SERVICE_ROLE_KEY: 'test-service-key', SUPABASE_SECRET_KEYS: '{}' }
  const previous = Object.entries(env).map(([key]) => [key, Deno.env.get(key)] as const)
  let handler: Handler = unexpected
  try {
    for (const [key, value] of Object.entries(env)) Deno.env.set(key, value)
    // Capture the real entrypoints without listening on a port. All backend I/O stays in memory.
    Deno.serve = ((callback: Handler) => { handler = callback }) as typeof Deno.serve
    globalThis.fetch = async (input, init) => {
      const req = new Request(input, init)
      const url = new URL(req.url)
      calls.push(url.pathname)
      if (url.origin === oidcIssuer) {
        if (url.pathname === '/.well-known/openid-configuration') {
          return Response.json({ issuer: oidcIssuer, jwks_uri: oidcIssuer + '/jwks' })
        }
        if (url.pathname === '/jwks') return Response.json({ keys: [oidc.jwk] })
        return unexpected()
      }
      equal(url.origin, api, 'fixture backend origin')
      if (url.pathname === '/auth/v1/user') {
        account = req.headers.get('authorization')?.replace(/^Bearer /i, '') || ''
        if (roles.includes(account) || account === 'no-access') return Response.json(user)
        return Response.json({ message: 'invalid or expired session' }, { status: 401 })
      }
      const args = await req.json()
      const name = url.pathname.split('/').at(-1)
      switch (name) {
        case 'farm_watch_authorize_user_v1_internal': return Response.json(account !== 'no-access')
        case 'farm_watch_get_account_role_v1_internal': return Response.json(account)
        case 'farm_watch_validate_materialization_worker_v1_internal':
          return Response.json(args.p_token === 'fixture-worker')
        case 'farm_watch_get_environment_context_v1_internal':
          return Response.json(args.p_slug === property ? { context: cached, retrieved_at: stamp } : null)
        case 'farm_watch_get_environment_anchor_v1_internal': return Response.json(null)
        case 'farm_watch_get_regulatory_anchor_v1_internal':
        case 'farm_watch_get_land_anchor_v1_internal':
          return Response.json(args.p_slug === property ? { property_id: user.id } : null)
        case 'farm_watch_get_regulatory_context_v1_internal':
          return Response.json({ static_context: cached, faa_context: cached, static_retrieved_at: stamp, faa_checked_at: stamp })
        case 'farm_watch_get_land_context_v1_internal':
          return Response.json({ context: landContext, retrieved_at: stamp })
        case 'farm_watch_get_landscape_physical_context_v1_internal':
          return Response.json({ status: 'available', context: { method: 'barrier_aware_landscape_raster_context_v1' }, retrieved_at: stamp })
        case 'farm_watch_get_materialization_external_deps_v1_internal': return Response.json([])
        case 'farm_watch_get_materialization_v1_internal':
          return Response.json(args.p_slug === property ? { status: 'pending' } : null)
        default: return unexpected()
      }
    }

    const read = 'GET, OPTIONS'
    const readWrite = 'GET, POST, OPTIONS'
    const pins = 'GET, POST, PATCH, DELETE, OPTIONS'
    const auth = async (token: string) => {
      calls.push('auth')
      return { data: { user: roles.includes(token) || token === 'no-access' ? user : null } }
    }
    const caller = (token: string) => ({
      auth: { getUser: () => auth(token) },
      rpc: async (_name: string, args: Record<string, unknown>) => {
        calls.push('rpc')
        if (token === 'no-access' || Object.values(args).includes('other-property')) return { error: { code: '42501' } }
        return { data: { photos: [], pins: [] } }
      },
    })
    const privateHandler = createPrivateHandler({
      auth: { getUser: async (token: string) => { account = token; return await auth(token) } },
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push(name)
        if (name === 'farm_watch_authorize_user_v1_internal') return { data: account !== 'no-access' }
        if (name === 'farm_watch_get_account_role_v1_internal') return { data: account }
        if (name === 'farm_watch_get_property_v1_internal') {
          return { data: args.p_slug === property ? { id: user.id, slug: property, display_name: 'Synthetic' } : null }
        }
        return unexpected()
      },
    })
    const propertyQuery = `property=${property}`
    const endpoints: { name: string; methods: string; handler: Handler; query: string; success: number; other?: number }[] = [
      { name: 'private', methods: read, handler: privateHandler, query: propertyQuery + '&context=bootstrap', success: 200, other: 404 },
      { name: 'map-pins', methods: pins, handler: createMapPinsHandler(caller), query: propertyQuery, success: 200, other: 404 },
      { name: 'pin-photos', methods: pins, handler: createPinPhotosHandler(caller, unexpected, unexpected), query: propertyQuery + '&pin=' + pin, success: 200, other: 404 },
      { name: 'gallery-uploads', methods: 'GET, POST, DELETE, OPTIONS', handler: createHomeGalleryUploadsHandler(caller, unexpected, unexpected), query: propertyQuery, success: 200, other: 404 },
    ]
    await import('../supabase/functions/farm-watch-environment/index.ts')
    endpoints.push({ name: 'environment', methods: read, handler, query: propertyQuery + '&date=2026-01-01', success: 200, other: 503 })
    await import('../supabase/functions/farm-watch-regulatory/index.ts')
    endpoints.push({ name: 'regulatory', methods: read, handler, query: propertyQuery, success: 200, other: 503 })
    await import('../supabase/functions/farm-watch-land/index.ts')
    endpoints.push({ name: 'land', methods: readWrite, handler, query: propertyQuery, success: 200, other: 503 })
    await import('../supabase/functions/farm-watch-materialization/index.ts')
    endpoints.push({ name: 'materialization', methods: readWrite, handler, query: propertyQuery + '&product=terrain', success: 200, other: 200 })

    for (const endpoint of endpoints) {
      await t.step(endpoint.name, async () => {
        const { name, methods, handler: run, query, success, other } = endpoint
        function headers(response: Response, origin: string | undefined, preflight = false) {
          const values = response.headers
          const alwaysVary = ['map-pins', 'pin-photos', 'gallery-uploads'].includes(name)
          equal(values.get('access-control-allow-origin'), origin ?? null, 'allow origin')
          equal(values.get('vary'), origin || alwaysVary ? 'Origin' : null, 'vary')
          equal(values.get('access-control-allow-methods'), origin ? methods : null, 'allow methods')
          equal(values.get('access-control-allow-headers'), origin
            ? alwaysVary ? 'authorization, apikey, content-type' : 'authorization, content-type, apikey'
            : null, 'allow headers')
          equal(values.get('access-control-allow-credentials'), null, 'credentials')
          equal(values.get('access-control-max-age'), null, 'preflight max age')
          equal(values.get('timing-allow-origin'), name === 'private' ? origin ?? null : null, 'timing origin')
          equal(values.get('access-control-expose-headers'), name === 'private' && !preflight ? 'Server-Timing' : null, 'exposed headers')
          equal(values.has('server-timing'), name === 'private' && !preflight, 'server timing')
          equal(values.get('cache-control'), 'no-store, max-age=0', 'cache control')
          equal(values.get('x-content-type-options'), 'nosniff', 'content type protection')
          equal(values.get('referrer-policy'), 'no-referrer', 'referrer policy')
          equal(values.get('content-type'), 'application/json; charset=utf-8', 'content type')
        }

        for (const origin of [...allowed, undefined]) {
          const before = calls.length
          for (const method of methods.split(', ').filter(method => method !== 'OPTIONS')) {
            const preflightRequest = request(origin, 'OPTIONS', query, undefined, undefined, method)
            if (name === 'map-pins' || name === 'pin-photos' || method === 'POST' || method === 'PATCH') {
              preflightRequest.headers.set('access-control-request-headers', 'authorization, apikey, content-type')
            }
            const preflight = await run(preflightRequest)
            equal(preflight.status, 204, 'preflight status')
            equal(await preflight.text(), '', 'preflight body')
            headers(preflight, origin, true)
          }
          const unsupportedPreflight = request(origin, 'OPTIONS', query, undefined, undefined, 'PUT')
          unsupportedPreflight.headers.set('access-control-request-headers', 'x-unused')
          const unsupported = await run(unsupportedPreflight)
          equal(unsupported.status, 204, 'existing preflight status for unadvertised capabilities')
          headers(unsupported, origin, true)
          equal(calls.length, before, 'preflight dependency calls')
          for (const token of [undefined, 'invalid', 'expired', 'no-access']) {
            const denied = await run(request(origin, 'GET', query, token))
            equal(denied.status, 404, 'session or account denial')
            headers(denied, origin)
          }
          for (const role of roles) {
            const response = await run(request(origin, 'GET', query, role))
            equal(response.status, success, 'authorized request status')
            headers(response, origin)
            if (name === 'private') {
              equal((await response.json()).access.account_role, role, 'server account role')
              if (role === 'viewer') {
                const refresh = await run(request(origin, 'GET', query.replace('bootstrap', 'refresh'), role))
                equal(refresh.status, 404, 'viewer refresh denial')
                headers(refresh, origin)
              }
            }
            if (other !== undefined) {
              const crossProperty = await run(request(origin, 'GET', query.replace(property, 'other-property'), role))
              equal(crossProperty.status, other, 'unavailable or unauthorized property')
              headers(crossProperty, origin)
              if (name === 'materialization') {
                const state = await crossProperty.json()
                equal(state.status, 'missing', 'unknown property state')
                equal(state.artifact, null, 'unknown property artifact')
              }
            }
          }
        }

        for (const origin of rejected) {
          const before = calls.length
          for (const method of ['OPTIONS', 'GET']) {
            const denied = await run(request(origin, method, query, method === 'GET' ? 'owner' : undefined))
            equal(denied.status, 404, 'unrecognized origin')
            headers(denied, undefined)
          }
          equal(calls.length, before, 'rejected origin dependency calls')
        }
        for (const origin of [...production, undefined]) {
          const worker = ['land', 'materialization'].includes(name)
          const media = ['pin-photos', 'gallery-uploads'].includes(name)
          const target = media ? query + '&revision=1' : query
          const body = name === 'map-pins' ? '{"title":"Synthetic","longitude":0,"latitude":0}' : '{}'
          const denied = await run(request(origin, 'POST', target, worker ? undefined : 'no-access', body,
            'GET', media ? 'image/webp' : 'application/json'))
          equal(denied.status, 404, 'unauthorized mutation')
          headers(denied, origin)
          if (worker) {
            const invalid = await run(request(origin, 'POST', query, undefined, '{"worker_token":"invalid"}'))
            equal(invalid.status, 404, 'invalid worker token')
            headers(invalid, origin)
            if (name === 'materialization') {
              const invalidOidc = await run(request(origin, 'POST', query, 'not-an-oidc-token', '{}'))
              equal(invalidOidc.status, 404, 'invalid worker OIDC token')
              headers(invalidOidc, origin)
              const readBody = JSON.stringify({ property, product: 'terrain', operation: 'read' })
              const scheduled = await run(request(origin, 'POST', query, oidc.token, readBody))
              equal(scheduled.status, 200, 'authorized scheduled OIDC read from synthetic state')
              headers(scheduled, origin)
            }
            const workerBody = JSON.stringify({ worker_token: 'fixture-worker', property, product: 'terrain', operation: 'read' })
            const authorized = await run(request(origin, 'POST', query, undefined, workerBody))
            equal(authorized.status, 200, 'authorized worker read from synthetic state')
            headers(authorized, origin)
          }
        }
      })
    }
  } finally {
    globalThis.fetch = originalFetch
    Deno.serve = originalServe
    for (const [key, value] of previous) {
      if (value === undefined) Deno.env.delete(key)
      else Deno.env.set(key, value)
    }
  }
})
