import { createProviderRequest, ProviderFailure, type ProviderRequestOptions } from './farm-watch-provider-request.ts'

const url = 'https://provider.test/ImageServer/getSamples?signature=private-signature'
const init = { method: 'POST', body: 'geometry=private-coordinates' }

function assert(condition: unknown, message = 'assertion failed'): asserts condition {
  if (!condition) throw new Error(message)
}

async function failure(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    assert(error instanceof ProviderFailure)
    return error
  }
  throw new Error('expected provider failure')
}

function fixture(
  responses: ((signal: AbortSignal) => Response | Promise<Response>)[],
  options: ProviderRequestOptions = {},
) {
  const delays: number[] = []
  const diagnostics: string[] = []
  let calls = 0
  const request = createProviderRequest(async (input, requestInit) => {
    assert(input === url && requestInit?.method === init.method && requestInit.body === init.body)
    const reply = responses.at(calls++)
    assert(reply && requestInit.signal)
    return await reply(requestInit.signal)
  }, {
    retry: true, random: () => 0, sleep: async (ms) => { delays.push(ms) },
    onRetry: (diagnostic) => diagnostics.push(diagnostic), ...options,
  })
  return {
    run: () => request(url, init, 'sample_query', (response) => response.text(), 3),
    calls: () => calls, delays, diagnostics,
  }
}

const success = () => new Response('complete')
const status = (code: number, headers?: HeadersInit) => () => new Response('private-provider-body', { status: code, headers })

Deno.test('success returns immediately and permitted gateway failures recover with identical requests', async () => {
  for (const code of [null, 408, 502, 503, 504]) {
    const f = fixture(code ? [status(code), success] : [success])
    assert(await f.run() === 'complete')
    assert(f.calls() === (code ? 2 : 1))
    assert(f.delays.length === (code ? 1 : 0))
  }
  const f = fixture([() => { throw new TypeError('private-signature') }, success])
  assert(await f.run() === 'complete' && f.calls() === 2)
  assert(f.diagnostics[0].includes('network_failure') && !f.diagnostics[0].includes('private'))
})

Deno.test('rate limits honor Retry-After within budget and release failed response bodies', async () => {
  let cancelled = false
  const f = fixture([() => new Response(new ReadableStream({ cancel() { cancelled = true } }), {
    status: 429, headers: { 'retry-after': '2' },
  }), success])
  assert(await f.run() === 'complete' && f.delays[0] === 2000 && cancelled)
  const long = fixture([status(429, { 'retry-after': '90' }), success])
  assert((await failure(long.run)).message.includes('retry_budget_exhausted=true'))
  assert(long.calls() === 1 && !long.delays.length)
})

Deno.test('timeouts include response-body consumption', async () => {
  const f = fixture([(signal) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
    },
  })), success], { attemptTimeoutMs: 15 })
  assert(await f.run() === 'complete' && f.calls() === 2)
  assert(f.diagnostics[0].includes('request_timeout'))
})

Deno.test('permanent HTTP errors and ambiguous 500 are not retried', async () => {
  for (const code of [400, 401, 403, 500]) {
    const f = fixture([status(code), success])
    const error = await failure(f.run)
    assert(error.category === 'permanent_provider_failure' && f.calls() === 1)
    assert(error.message.includes('http_status=' + code) && !error.message.includes('private-'))
  }
})

Deno.test('retry exhaustion, capped jitter, and the shared observation allowance', async () => {
  const f = fixture(Array.from({ length: 9 }, () => status(504)), { random: () => 0.99 })
  for (let i = 0; i < 3; i++) {
    const error = await failure(f.run)
    assert(error.category === 'transient_provider_failure')
    assert(error.message.includes('attempts=3') && error.message.includes('retry_budget_exhausted=true'))
  }
  // A later page or source can make its first request, but cannot add more retries.
  const shared = fixture(Array.from({ length: 10 }, () => status(504)))
  for (let i = 0; i < 4; i++) await failure(shared.run)
  assert(shared.calls() === 10 && shared.delays.length === 6)
  assert(f.delays[0] === 698 && f.delays[1] === 1198)
})

Deno.test('caller cancellation interrupts real backoff before another fetch', async () => {
  const controller = new AbortController()
  let calls = 0
  const request = createProviderRequest(() => {
    calls++
    return Promise.resolve(new Response(null, { status: 503 }))
  }, {
    retry: true, signal: controller.signal,
    onRetry: () => setTimeout(() => controller.abort(), 0),
  })
  const error = await failure(() => request(url, init, 'sample_query', (response) => response.text(), 3))
  assert(error.category === 'cancelled' && calls === 1)
})

Deno.test('production defaults to a single attempt', async () => {
  const f = fixture([status(504), success], { retry: false })
  assert((await failure(f.run)).category === 'transient_provider_failure' && f.calls() === 1)
})
