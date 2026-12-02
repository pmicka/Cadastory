export type ProviderFailureCategory =
  | 'transient_provider_failure'
  | 'permanent_provider_failure'
  | 'contract_violation'
  | 'incomplete_observation'
  | 'internal_failure'
  | 'cancelled'

export class ProviderFailure extends Error {
  constructor(readonly category: ProviderFailureCategory, message: string) {
    super(message)
  }
}

type Operation =
  | 'service_metadata'
  | 'catalog_query'
  | 'catalog_pagination'
  | 'sample_query'
  | 'item_discovery'
  | 'asset_identity'

const transientStatuses = new Set([408, 429, 502, 503, 504])
const sourceTimeoutMs = 20_000
const retryWindowMs = 45_000
const maximumDelayMs = 4_000
const userAgent = 'Cadastory-Farm-Watch-Source-Identity/1.0 (+https://pmicka.com)'

export function providerHttpCategory(status: number): ProviderFailureCategory {
  return transientStatuses.has(status) ? 'transient_provider_failure' : 'permanent_provider_failure'
}

function retryAfter(value: string | null, now: number): number {
  if (!value) return 0
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now
  return Number.isNaN(delay) ? 0 : Math.max(0, delay)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

export type ProviderRequestOptions = {
  retry?: boolean
  signal?: AbortSignal
  /** Inject timing controls in synthetic tests. */
  attemptTimeoutMs?: number
  random?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  onRetry?: (diagnostic: string) => void
}

export function createProviderRequest(fetchImpl: typeof fetch, options: ProviderRequestOptions = {}) {
  let retriesLeft = 6
  return async function request<T>(
    url: string,
    init: RequestInit,
    operation: Operation,
    read: (response: Response) => Promise<T>,
    maxAttempts = 1,
  ): Promise<T> {
    const started = performance.now()
    const limit = options.retry ? maxAttempts : 1
    const parentSignals = [options.signal, init.signal].filter((signal): signal is AbortSignal => Boolean(signal))
    const parent = parentSignals.length ? AbortSignal.any(parentSignals) : undefined
    const deadline = AbortSignal.timeout(retryWindowMs)
    const budgetSignal = parent ? AbortSignal.any([parent, deadline]) : deadline
    const headers = new Headers(init.headers)
    if (!headers.has('user-agent')) headers.set('user-agent', userAgent)
    const method = init.method ?? 'GET'
    const provider = new URL(url).hostname
    for (let attempt = 1; attempt <= limit; attempt++) {
      const attemptStart = performance.now()
      const timeout = AbortSignal.timeout(options.attemptTimeoutMs ?? sourceTimeoutMs)
      const signal = AbortSignal.any([budgetSignal, timeout])
      let category: ProviderFailureCategory
      let reason: string
      let retryAfterMs = 0
      let response: Response | undefined
      try {
        signal.throwIfAborted()
        response = await fetchImpl(url, { ...init, headers, signal })
        if (response.ok) {
          const result = await read(response)
          signal.throwIfAborted()
          return result
        }
        category = providerHttpCategory(response.status)
        reason = 'http_failure'
        retryAfterMs = retryAfter(response.headers.get('retry-after'), Date.now())
      } catch (error) {
        if (parent?.aborted) {
          category = 'cancelled'
          reason = parent.reason?.name === 'TimeoutError' ? 'observation_deadline' : 'caller_cancelled'
        } else if (deadline.aborted) {
          category = 'transient_provider_failure'
          reason = 'retry_deadline'
        } else if (timeout.aborted) {
          category = 'transient_provider_failure'
          reason = 'request_timeout'
        } else if (error instanceof ProviderFailure) {
          category = error.category
          reason = error.message
        } else if (error instanceof TypeError || (error instanceof DOMException && error.name === 'NetworkError')) {
          category = 'transient_provider_failure'
          reason = 'network_failure'
        } else {
          category = 'internal_failure'
          reason = 'unexpected_request_error'
        }
      } finally {
        // Release unsuccessful response streams without buffering upstream error pages.
        if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {})
      }
      const eligible = category === 'transient_provider_failure'
      const delay = Math.max(retryAfterMs, 500 * 2 ** (attempt - 1) + Math.floor((options.random ?? Math.random)() * 200))
      const canRetry = eligible && !budgetSignal.aborted && attempt < limit && retriesLeft > 0 &&
        delay <= maximumDelayMs && performance.now() - started + delay < retryWindowMs
      const requestMs = Math.round(performance.now() - attemptStart)
      const diagnostic = (exhausted: boolean) => [
        'provider=' + provider, 'operation=' + operation, 'method=' + method,
        ...(response ? ['http_status=' + response.status] : []), reason,
        'attempts=' + attempt, 'retryable=' + eligible, 'retry_budget_exhausted=' + exhausted,
        'request_ms=' + requestMs, 'elapsed_ms=' + Math.round(performance.now() - started),
      ].join(' ')
      if (!canRetry) throw new ProviderFailure(category, diagnostic(eligible && limit > 1))
      retriesLeft--
      options.onRetry?.(category + ' ' + diagnostic(false) + ' backoff_ms=' + delay)
      try {
        await (options.sleep ?? sleep)(delay, budgetSignal)
      } catch {
        if (deadline.aborted && !parent?.aborted) {
          throw new ProviderFailure('transient_provider_failure', diagnostic(true) + ' retry_deadline_during_backoff')
        }
        throw new ProviderFailure('cancelled', diagnostic(false) +
          (parent?.reason?.name === 'TimeoutError' ? ' observation_deadline_during_backoff' : ' cancelled_during_backoff'))
      }
    }
    throw new ProviderFailure('internal_failure', 'provider request attempt loop exited unexpectedly')
  }
}

export type ProviderRequest = ReturnType<typeof createProviderRequest>
