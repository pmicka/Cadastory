import { createProviderRequest } from '../supabase/functions/_shared/farm-watch-provider-request.ts'
import {
  appendFarmWatchExternalIdentitySignature,
  FARM_WATCH_EXTERNAL_DEPENDENCY_KEYS,
  type FarmWatchExternalSourceObservation,
  farmWatchExternalIdentityOverrides,
  farmWatchExternalIdentitySignatureKey,
  resolveFarmWatchExternalSourceIdentities,
} from '../supabase/functions/_shared/farm-watch-external-source-identity.ts'
import {
  buildLidarSourceArtifact,
} from '../supabase/functions/_shared/farm-watch-lidar-source.ts'
import {
  FARM_WATCH_LEAF_OFF_PRODUCT,
  leafOffSourceCatalogWhere,
  leafOffSourceMosaicRule,
} from '../supabase/functions/_shared/farm-watch-leaf-off-contract.ts'
import {
  FARM_WATCH_TCC_SOURCE,
  farmWatchTccCatalogWhere,
  farmWatchTccMosaicRule,
} from '../supabase/functions/_shared/farm-watch-tcc-contract.ts'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const fakeA = 'a'.repeat(64)
const fakeB = 'b'.repeat(64)
const signature = appendFarmWatchExternalIdentitySignature(
  'product=test',
  [
    {
      key: 'external:kyfromabove-phase3-dem',
      status: 'available',
      authoritative: true,
      resolution_status: 'synthetic',
      identity_sha256: fakeB,
      observed_at: '2026-09-29T00:00:00Z',
      evidence: {},
    },
    {
      key: 'external:kyfromabove-lidar-stac',
      status: 'available',
      authoritative: true,
      resolution_status: 'synthetic',
      identity_sha256: fakeA,
      observed_at: '2026-09-29T00:00:00Z',
      evidence: {},
    },
  ],
)
assert(
  signature ===
    'product=test|' +
    farmWatchExternalIdentitySignatureKey('external:kyfromabove-lidar-stac') + '=' + fakeA + '|' +
    farmWatchExternalIdentitySignatureKey('external:kyfromabove-phase3-dem') + '=' + fakeB,
  'external identity source-signature binding is not canonical',
)

const overrides = farmWatchExternalIdentityOverrides([
  {
    key: 'external:kyfromabove-phase3-dem',
    status: 'available',
    authoritative: true,
    resolution_status: 'synthetic',
    identity_sha256: fakeA,
    observed_at: '2026-09-29T00:00:00Z',
    evidence: {},
  },
])
assert(
  overrides['external:kyfromabove-phase3-dem']?.identity_sha256 === fakeA,
  'external identity override is missing',
)

const postgrestExternalDependencyRpc = 'farm_watch_get_materialization_external_deps_v1_internal'
assert(
  postgrestExternalDependencyRpc.length <= 63,
  'PostgREST RPC identifier exceeds PostgreSQL 63-character identifier limit',
)

assert(
  FARM_WATCH_EXTERNAL_DEPENDENCY_KEYS.length === 8 &&
  new Set(FARM_WATCH_EXTERNAL_DEPENDENCY_KEYS).size === 8,
  'external dependency resolver must cover exactly eight unique P0.2 slots',
)



const testBoundary = {
  type: 'Polygon',
  coordinates: [[
    [-84.89, 38.31],
    [-84.88, 38.31],
    [-84.88, 38.32],
    [-84.89, 38.32],
    [-84.89, 38.31],
  ]],
}

function stacFeature(id: string, geometry: any, assetHref: string) {
  return {
    type: 'Feature',
    id,
    bbox: [-84.90, 38.30, -84.87, 38.33],
    geometry,
    properties: {
      datetime: '2024-01-01T00:00:00Z',
      created: '2024-01-01T00:00:00Z',
      updated: '2026-01-01T00:00:00Z',
      'pc:count': 100,
      'pc:density': 12,
      'pc:type': 'lidar',
      'pc:encoding': 'copc',
    },
    assets: {
      data: {
        href: assetHref,
        type: 'application/vnd.laszip+copc',
        roles: ['data'],
      },
    },
  }
}

const geometryA = {
  type: 'Polygon',
  coordinates: [[
    [-84.91, 38.29],
    [-84.86, 38.29],
    [-84.86, 38.34],
    [-84.91, 38.34],
    [-84.91, 38.29],
  ]],
}
const geometryB = {
  type: 'Polygon',
  coordinates: [[
    [-84.91, 38.29],
    [-84.86, 38.29],
    [-84.86, 38.34],
    [-84.885, 38.325],
    [-84.91, 38.34],
    [-84.91, 38.29],
  ]],
}

const pagedStacFetch: typeof fetch = async (input, init) => {
  const url = String(input)
  if (!url.includes('/search')) throw new Error('unexpected STAC test URL: ' + url)
  const body = JSON.parse(String(init?.body || '{}'))
  const second = body.token === 'page-2'
  const feature = second
    ? stacFeature('tile-2', geometryA, 'https://example.test/tile-2.copc.laz')
    : stacFeature('tile-1', geometryA, 'https://example.test/tile-1.copc.laz')
  return new Response(JSON.stringify({
    type: 'FeatureCollection',
    numberMatched: 2,
    features: [feature],
    links: second
      ? []
      : [{
        rel: 'next',
        href: 'https://spved5ihrl.execute-api.us-west-2.amazonaws.com/search',
        method: 'POST',
        body: { token: 'page-2' },
      }],
  }), {
    status: 200,
    headers: { 'content-type': 'application/geo+json' },
  })
}

const pagedStac = await buildLidarSourceArtifact(
  testBoundary,
  pagedStacFetch,
  ['laz-phase3'],
)
assert(
  pagedStac.artifact.collections[0]?.matched_item_count === 2 &&
  pagedStac.artifact.collections[0]?.search?.page_count === 2 &&
  pagedStac.artifact.collections[0]?.search?.pagination_complete === true,
  'STAC pagination did not consume the complete selected item set',
)

async function stacIdentityWithGeometry(geometry: any) {
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    if (String(init?.method || 'GET').toUpperCase() === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { etag: '"geometry-test-etag"' },
      })
    }
    if (url.includes('/search')) {
      const body = JSON.parse(String(init?.body || '{}'))
      const collection = String(body?.collections?.[0] || 'unknown')
      return new Response(JSON.stringify({
        type: 'FeatureCollection',
        numberMatched: 1,
        features: [
          stacFeature(
            collection + '-tile',
            geometry,
            'https://example.test/' + collection + '.copc.laz',
          ),
        ],
        links: [],
      }), {
        status: 200,
        headers: { 'content-type': 'application/geo+json' },
      })
    }
    throw new Error('unexpected STAC identity URL: ' + url)
  }
  const rows = await resolveFarmWatchExternalSourceIdentities({
    boundary: testBoundary,
    dependencyKeys: ['external:kyfromabove-lidar-stac'],
    fetchImpl: mockFetch,
  })
  return String(rows[0]?.identity_sha256 || '')
}

const geometryIdentityA = await stacIdentityWithGeometry(geometryA)
const geometryIdentityB = await stacIdentityWithGeometry(geometryB)
assert(
  geometryIdentityA !== geometryIdentityB,
  'STAC identity did not change when footprint geometry changed under the same item/bbox',
)

function arcgisMock(args: {
  incompleteSamples?: boolean
  paginatedCatalog?: boolean
  missingContinuation?: boolean
  sampleCount?: number
} = {}): typeof fetch {
  return async (input, init) => {
    const url = String(input)
    const method = String(init?.method || 'GET').toUpperCase()
    if (method === 'POST' && /ImageServer\/?$/.test(url)) {
      return new Response(JSON.stringify({
        name: 'Mock/ImageServer',
        serviceItemId: null,
        fields: [{ name: 'OBJECTID', type: 'esriFieldTypeOID', alias: 'OBJECTID' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/sharing/rest/search?')) {
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (method === 'POST' && url.endsWith('/query')) {
      const params = new URLSearchParams(String(init?.body || ''))
      const offset = Number(params.get('resultOffset') || 0)
      const first = offset === 0
      return new Response(JSON.stringify({
        exceededTransferLimit: Boolean(args.paginatedCatalog && first),
        features: args.missingContinuation && !first ? [] : [{
          attributes: {
            OBJECTID: first ? 1 : 2,
            Name: first ? 'first' : 'second',
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (method === 'POST' && url.endsWith('/getSamples')) {
      const params = new URLSearchParams(String(init?.body || ''))
      const geometry = JSON.parse(String(params.get('geometry') || '{}'))
      const points = Array.isArray(geometry?.points) ? geometry.points : []
      const count = args.sampleCount ?? (args.incompleteSamples ? Math.min(1, points.length) : points.length)
      return new Response(JSON.stringify({
        samples: Array.from({ length: count }, (_, index) => ({
          locationId: index,
          value: String(100 + index),
        })),
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error('unexpected ArcGIS test URL: ' + method + ' ' + url)
  }
}

const completeArcgis = await resolveFarmWatchExternalSourceIdentities({
  boundary: testBoundary,
  dependencyKeys: ['external:kyfromabove-phase3-dem'],
  fetchImpl: arcgisMock({ paginatedCatalog: true }),
  requireAll: false,
})
assert(
  completeArcgis[0]?.status === 'available' &&
  (completeArcgis[0]?.evidence as any)?.catalog_observation?.page_count === 2 &&
  (completeArcgis[0]?.evidence as any)?.catalog_observation?.complete === true &&
  (completeArcgis[0]?.evidence as any)?.sample_observation?.complete === true,
  'ArcGIS provider observation did not preserve complete catalog/sample scope',
)

const observedCatalog = await resolveFarmWatchExternalSourceIdentities({
  boundary: testBoundary,
  dependencyKeys: ['external:kyfromabove-phase3-dem'],
  fetchImpl: arcgisMock(),
})
for (const recovered of [true, false]) {
  const mock = arcgisMock()
  const firstBodies = new Map<string, string>()
  const rechecks = new Map<string, number>()
  const observed = await resolveFarmWatchExternalSourceIdentities({
    boundary: testBoundary,
    dependencyKeys: ['external:kyfromabove-phase3-dem'],
    requireAll: false,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input))
      const operation = url.pathname.split('/').at(-1) || ''
      if (!['query', 'getSamples'].includes(operation)) return mock(input, init)
      assert(init?.method === 'POST', 'DEM geometry must stay in the POST body')
      const body = String(init?.body)
      if (!url.searchParams.has('_')) {
        firstBodies.set(operation, body)
        return operation === 'query'
          ? Response.json({ features: [] })
          : Response.json({ error: { code: 400, message: 'Invalid or missing input parameters.' } })
      }
      rechecks.set(operation, (rechecks.get(operation) || 0) + 1)
      assert(body === firstBodies.get(operation) && !url.searchParams.has('geometry'), 'DEM recheck changed query scope')
      if (!recovered && operation === 'getSamples') return Response.json({ samples: [] })
      return mock(url.origin + url.pathname, init)
    },
  })
  assert(rechecks.get('query') === 1 && rechecks.get('getSamples') === 1, 'DEM probes must be rechecked only once')
  assert(recovered
    ? observed[0]?.status === 'available' && observed[0]?.identity_sha256 === observedCatalog[0]?.identity_sha256
    : observed[0]?.status === 'unavailable', 'DEM recheck changed identity or failed open')
}

const incompleteArcgis = await resolveFarmWatchExternalSourceIdentities({
  boundary: testBoundary,
  dependencyKeys: ['external:kyfromabove-phase3-dem'],
  fetchImpl: arcgisMock({ incompleteSamples: true }),
  requireAll: false,
})
assert(
  incompleteArcgis[0]?.status === 'unavailable' &&
  String(incompleteArcgis[0]?.error || '').includes('sample coverage incomplete'),
  'incomplete ArcGIS sample responses must fail closed',
)

let unknownKeyRejected = false
try {
  await resolveFarmWatchExternalSourceIdentities({
    boundary: testBoundary,
    dependencyKeys: ['external:not-a-real-source'],
    fetchImpl: arcgisMock(),
  })
} catch {
  unknownKeyRejected = true
}
assert(unknownKeyRejected, 'unknown external dependency keys must fail closed')

const phase3 = FARM_WATCH_LEAF_OFF_PRODUCT.sources.find((row) => row.id === 'ky-phase3')!
const phase2 = FARM_WATCH_LEAF_OFF_PRODUCT.sources.find((row) => row.id === 'ky-franklin-2019')!
assert(
  leafOffSourceCatalogWhere(phase3) ===
    "Category = 1 AND Name LIKE 'N%_2024_Season1_3IN_cog'" &&
  leafOffSourceCatalogWhere(phase2) ===
    "Category = 1 AND Name LIKE 'N%_2019'",
  'fixed historical imagery acquisition selection is not exact',
)
assert(
  leafOffSourceMosaicRule(phase3).where === leafOffSourceCatalogWhere(phase3) &&
  leafOffSourceMosaicRule(phase2).where === leafOffSourceCatalogWhere(phase2),
  'fixed imagery resolver and builder mosaic selection can drift',
)

assert(
  FARM_WATCH_TCC_SOURCE.catalogName ===
    'nlcd_tcc_conus_wgs84_v2025_6_20250101_20251231' &&
  farmWatchTccCatalogWhere() ===
    "name = 'nlcd_tcc_conus_wgs84_v2025_6_20250101_20251231'" &&
  farmWatchTccMosaicRule().where === farmWatchTccCatalogWhere(),
  'shared TCC contract does not pin the exact v2025-6 catalog item',
)

const materializationEdge = await Deno.readTextFile(
  'supabase/functions/farm-watch-materialization/index.ts',
)
const lidarMaterializer = await Deno.readTextFile(
  'scripts/farm-watch-lidar-physical-materialize.ts',
)
const leafOffMaterializer = await Deno.readTextFile(
  'scripts/farm-watch-leaf-off-materialize.ts',
)
const terrainMaterializer = await Deno.readTextFile(
  'scripts/farm-watch-terrain-materialize.ts',
)
const externalResolver = await Deno.readTextFile(
  'supabase/functions/_shared/farm-watch-external-source-identity.ts',
)
const neutralPrimitives = await Deno.readTextFile(
  'supabase/functions/_shared/farm-watch-neutral-primitives.ts',
)
const solarExposure = await Deno.readTextFile(
  'supabase/functions/_shared/farm-watch-solar-exposure.ts',
)
const tccContract = await Deno.readTextFile(
  'supabase/functions/_shared/farm-watch-tcc-contract.ts',
)
assert(
  materializationEdge.includes(
    "pmicka/Cadastory/.github/workflows/farm-watch-lidar-physical.yml@refs/heads/main",
  ),
  'LiDAR physical workflow is not authorized to refresh canonical source coverage',
)
assert(
  lidarMaterializer.includes("product: 'lidar-source-coverage'") &&
  lidarMaterializer.indexOf('ensureCurrentLidarSourceCoverage()') <
    lidarMaterializer.indexOf("workerRequest({ operation: 'claim' })"),
  'LiDAR physical materializer must refresh source coverage before physical claim',
)
assert(
  terrainMaterializer.includes('resolveFarmWatchExternalSourceSignatureForProperty') &&
  terrainMaterializer.includes('p_source_signature: authoritativeSource.sourceSignature') &&
  terrainMaterializer.includes(
    'external_source_observations: completionSource.observations',
  ) &&
  terrainMaterializer.includes('recheckFarmWatchMaterializationIdentity({') &&
  terrainMaterializer.indexOf('.upload(artifactPath, artifactBytes') <
    terrainMaterializer.indexOf('recheckFarmWatchMaterializationIdentity({') &&
  terrainMaterializer.indexOf('recheckFarmWatchMaterializationIdentity({') <
    terrainMaterializer.indexOf('farm_watch_complete_materialization_build_v1_internal'),
  'terrain CLI can bypass authoritative DEM identity binding',
)

assert(
  leafOffMaterializer.includes('leafOffSourceMosaicRule(source)') &&
  leafOffMaterializer.includes("url.searchParams.set('mosaicRule'") &&
  leafOffMaterializer.includes('fixedImageryMosaicRule'),
  'leaf-off builder does not consume the same exact fixed imagery selection as freshness',
)
assert(
  externalResolver.includes('stac-selected-item-snapshot-v2') &&
  externalResolver.includes('geometry: item?.geometry') &&
  externalResolver.includes('SOLAR_DEM_IDENTITY_SUPPORT_METERS') &&
  externalResolver.includes('expectedCatalogCount: 1') &&
  externalResolver.includes('fixed-imagery-acquisition-provider-selection-v3'),
  'external resolver is missing source-selection fidelity invariants',
)
assert(
  neutralPrimitives.includes('farmWatchTccMosaicRule()') &&
  solarExposure.includes('solarCanopyMosaicRule()') &&
  tccContract.includes('nlcd_tcc_conus_wgs84_v2025_6_20250101_20251231') &&
  tccContract.includes('farmWatchTccCatalogWhere') &&
  tccContract.includes('farmWatchTccMosaicRule'),
  'TCC builder/read identity selection is not centralized on the exact release',
)
assert(
  externalResolver.includes('FARM_WATCH_TERRAIN_FORM_PRODUCT.landscapeDomainMeters') &&
  externalResolver.includes('FARM_WATCH_SOLAR_TERRAIN_PRODUCT.horizonSearchRadiusMeters') &&
  externalResolver.includes('2 * FARM_WATCH_SOLAR_TERRAIN_PRODUCT.supportCellMeters'),
  'solar DEM/3DEP identity support is not derived from the consumed support extent',
)

function checkObservation(
  rows: FarmWatchExternalSourceObservation[],
  keys: readonly string[],
  stage: 'first' | 'second',
  previous?: Map<string, string>,
) {
  const failures: string[] = []
  const identities = new Map<string, string>()
  for (const key of keys) {
    const matches = rows.filter((row) => row.key === key)
    if (matches.length !== 1) {
      failures.push(key + '=internal_failure unexpected dependency cardinality')
      continue
    }
    const [row] = matches
    if (row.status !== 'available') {
      failures.push(key + '=' + (row.error || 'incomplete_observation'))
    } else if (!row.authoritative || row.resolution_status === 'contract_only' ||
      !row.identity_sha256 || !/^[0-9a-f]{64}$/.test(row.identity_sha256)) {
      failures.push(key + '=contract_violation invalid authoritative identity')
    } else {
      identities.set(key, row.identity_sha256)
      if (previous && previous.get(key) !== row.identity_sha256) {
        failures.push(key + '=identity_instability authoritative hash changed between observations')
      }
    }
  }
  if (rows.some((row) => !keys.includes(row.key))) failures.push('internal_failure unexpected dependency')
  assert(!failures.length, 'observation=' + stage + ' ' + failures.join('; '))
  return identities
}

const usgsKey = 'external:usgs-3dep-dynamic'
const fixtureRetry = { retry: true, random: () => 0, sleep: async () => {} }
const observeUsgs = (fetchImpl: typeof fetch) => resolveFarmWatchExternalSourceIdentities({
  boundary: testBoundary,
  dependencyKeys: [usgsKey],
  fetchImpl,
  requireAll: false,
  providerRequest: fixtureRetry,
})
const initialUsgs = await observeUsgs(arcgisMock({ paginatedCatalog: true, sampleCount: 23 }))
const initialUsgsIdentities = checkObservation(initialUsgs, [usgsKey], 'first')
const mockUsgs = arcgisMock({ paginatedCatalog: true, sampleCount: 23 })
const paginationBodies: string[] = []
const recoveredUsgs = await observeUsgs(async (input, init) => {
  const body = String(init?.body)
  if (String(input).endsWith('/query') && new URLSearchParams(body).get('resultOffset') === '1') {
    paginationBodies.push(body)
    if (paginationBodies.length === 1) return new Response(null, { status: 504 })
  }
  return mockUsgs(input, init)
})
checkObservation(recoveredUsgs, [usgsKey], 'second', initialUsgsIdentities)
assert(paginationBodies.length === 2 && paginationBodies[0] === paginationBodies[1], 'retry changed the catalog page or extent')

for (const [name, mock, expected] of [
  ['catalog page', arcgisMock({ paginatedCatalog: true, missingContinuation: true }), 'catalog_pagination'],
  ['sample coverage', arcgisMock({ sampleCount: 22 }), 'sample coverage incomplete'],
  ['malformed JSON', (async (input, init) => String(input).endsWith('/getSamples')
    ? new Response('{broken') : await mockUsgs(input, init)) as typeof fetch, 'contract_violation'],
  ['exhaustion', (async (input, init) => String(input).endsWith('/getSamples')
    ? new Response(null, { status: 504 }) : await mockUsgs(input, init)) as typeof fetch, 'retry_budget_exhausted=true'],
] as const) {
  const rows = await observeUsgs(mock)
  assert(rows[0].status === 'unavailable' && !rows[0].identity_sha256, name + ' yielded an identity')
  let message = ''
  try { checkObservation(rows, [usgsKey], 'second', initialUsgsIdentities) }
  catch (error) { message = String(error) }
  assert(message.includes('observation=second') && message.includes(usgsKey) && message.includes(expected),
    name + ' lost the second-observation diagnostic')
}

const changedUsgs = await observeUsgs(arcgisMock({ paginatedCatalog: true, sampleCount: 25 }))
let unstable = false
try { checkObservation(changedUsgs, [usgsKey], 'second', initialUsgsIdentities) }
catch (error) { unstable = String(error).includes('identity_instability') }
assert(unstable, 'different authoritative identities must fail stability validation')

const kyRequests: { url: string; body: string }[] = []
const kyMock = arcgisMock()
const retriedKy = await resolveFarmWatchExternalSourceIdentities({
  boundary: testBoundary,
  dependencyKeys: ['external:kyfromabove-phase3-dem'],
  providerRequest: fixtureRetry,
  fetchImpl: async (input, init) => {
    const url = new URL(String(input))
    if (!url.pathname.endsWith('/query')) return kyMock(input, init)
    kyRequests.push({ url: url.toString(), body: String(init?.body) })
    if (kyRequests.length === 1) return new Response(null, { status: 503 })
    if (!url.searchParams.has('_')) return Response.json({ features: [] })
    return kyMock(url.origin + url.pathname, init)
  },
})
assert(kyRequests.length === 3 && kyRequests.every((row) => row.body === kyRequests[0].body) &&
  kyRequests[0].url === kyRequests[1].url && kyRequests[1].url !== kyRequests[2].url &&
  retriedKy[0].identity_sha256 === observedCatalog[0].identity_sha256,
  'KY transport and semantic recovery changed identity or exceeded their coordinated attempt budget')

if (Deno.args.includes('--bigmap-diagnostic')) {
  const url = 'https://data.fs.usda.gov/geodata/rastergateway/bigmap/'
  const html = await createProviderRequest(fetch)(url, { headers: { accept: 'text/html' } },
    'asset_identity', (response) => response.text())
  for (const code of ['0400', '0802', '0833']) {
    const published = new RegExp('data\\.spcd=["\']' + code + '["\']', 'i').test(html)
    console.log('BIGMAP_GATEWAY_SPCD_' + code + '=' + (published ? 'FOUND' : 'NOT_FOUND'))
  }
}

if (Deno.args.includes('--live')) {
  // Bounded validation geometry covering the Flat Creek validation-property area.
  // The resolver itself expands only as required by each product contract.
  const boundary = {
    type: 'Polygon',
    coordinates: [[
      [-84.8920, 38.3100],
      [-84.8720, 38.3100],
      [-84.8720, 38.3280],
      [-84.8920, 38.3280],
      [-84.8920, 38.3100],
    ]],
  }

  const keys = FARM_WATCH_EXTERNAL_DEPENDENCY_KEYS
  async function observe(stage: 'first' | 'second') {
    const controller = new AbortController()
    try {
      return await resolveFarmWatchExternalSourceIdentities({
        boundary,
        dependencyKeys: [...keys],
        requireAll: false,
        providerRequest: {
          retry: true,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
          onRetry: (diagnostic) => console.warn('observation=' + stage + ' ' + diagnostic),
        },
      })
    } finally {
      controller.abort()
    }
  }

  const first = await observe('first')
  const firstIdentities = checkObservation(first, keys, 'first')
  // Start fresh after a short pause. No result or provider cache crosses observations.
  await new Promise((resolve) => setTimeout(resolve, 1000))
  const second = await observe('second')
  checkObservation(second, keys, 'second', firstIdentities)

  console.log(JSON.stringify({
    status: 'passed',
    source_count: first.length,
    sources: first.map((row) => ({
      key: row.key,
      resolution_status: row.resolution_status,
      identity_sha256: row.identity_sha256,
    })),
  }, null, 2))
} else {
  console.log('Farm Watch external source identity invariants passed')
}
