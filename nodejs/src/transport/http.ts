import { ApiError, TransportError } from '../core/errors.js'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Logger } from '../logger/types.js'
import { parseWeixinApiJson } from '../protocol/json.js'
import { resolveFetch, type FetchFunction } from './fetch.js'
import type { HttpRequestOptions, HttpResponse, RetryPolicy } from './types.js'

const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 1_000,
  maxDelayMs: 10_000,
  isRetryable: (error: unknown) => {
    if (error instanceof ApiError) return false // API errors are definitive
    if (error instanceof TransportError) return true
    if (error instanceof Error) {
      return error.name === 'AbortError' || error.name === 'TimeoutError'
    }
    return false
  },
}

/**
 * HTTP client with timeout, retry, and structured error extraction.
 * Uses Node.js 22 built-in fetch — zero runtime dependencies.
 */
export class HttpClient {
  private readonly retryPolicy: RetryPolicy
  private readonly logger: Logger
  private readonly signal?: AbortSignal

  private readonly fetch: FetchFunction

  constructor(options: {
    logger: Logger
    signal?: AbortSignal
    retryPolicy?: Partial<RetryPolicy>
    fetch?: FetchFunction
  }) {
    this.logger = options.logger.child('http')
    this.signal = options.signal
    this.fetch = resolveFetch(options.fetch)
    this.retryPolicy = { ...DEFAULT_RETRY_POLICY, ...options.retryPolicy }
  }

  /**
   * Execute an HTTP request with retries.
   */
  async request<T>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    const requestSignal = this.signal && options.signal
      ? AbortSignal.any([this.signal, options.signal])
      : this.signal ?? options.signal
    options = { ...options, signal: requestSignal }

    let lastError: unknown

    const maxRetries = options.retry === true ? (options.maxRetries ?? this.retryPolicy.maxRetries) : 0
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      options.signal?.throwIfAborted()

      try {
        return await this.executeRequest<T>(options)
      } catch (error) {
        lastError = error

        const shouldRetry =
          !options.signal?.aborted &&
          attempt < maxRetries &&
          this.retryPolicy.isRetryable(error)

        if (shouldRetry) {
          const delay = Math.min(
            this.retryPolicy.baseDelayMs * 2 ** attempt,
            this.retryPolicy.maxDelayMs,
          )
          this.logger.debug(`Retry ${attempt + 1}/${maxRetries} in ${delay}ms`, {
            url: options.url,
          })
          await sleep(delay, undefined, { signal: options.signal })
          continue
        }

        throw error
      }
    }

    throw lastError
  }

  /**
   * Execute a JSON POST to the iLink API.
   * Handles the iLink-specific `ret` / `errcode` error format.
   */
  async apiPost<T>(
    baseUrl: string,
    endpoint: string,
    body: unknown,
    headers: Record<string, string>,
    options?: { timeoutMs?: number; signal?: AbortSignal; retry?: boolean },
  ): Promise<T> {
    const url = new URL(endpoint, normalizeBaseUrl(baseUrl)).toString()
    const response = await this.request<T>({
      method: 'POST',
      url,
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
      timeoutMs: options?.timeoutMs ?? 15_000,
      signal: options?.signal,
      retry: options?.retry,
    })
    return response.data
  }

  /**
   * Execute a GET request to the iLink API.
   */
  async apiGet<T>(
    baseUrl: string,
    path: string,
    headers?: Record<string, string>,
    options?: { timeoutMs?: number; signal?: AbortSignal; retry?: boolean; maxRetries?: number },
  ): Promise<T> {
    const url = new URL(path, normalizeBaseUrl(baseUrl)).toString()
    const response = await this.request<T>({
      method: 'GET',
      url,
      headers,
      timeoutMs: options?.timeoutMs ?? 15_000,
      signal: options?.signal,
      retry: options?.retry,
      maxRetries: options?.maxRetries,
    })
    return response.data
  }

  private async executeRequest<T>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    const { method, url, headers, body, timeoutMs = 15_000, signal } = options

    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal

    let response: Response
    try {
      response = await this.fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: requestSignal,
      })
    } catch (error) {
      if (isAbortError(error)) throw error
      throw new TransportError(
        `Network error: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }

    const text = await response.text()
    const data = text.trim() ? parseWeixinApiJson<Record<string, unknown>>(text) : {}

    // Check HTTP status
    if (!response.ok) {
      const message =
        (data as { errmsg?: string }).errmsg ??
        `HTTP ${response.status} from ${method} ${url}`
      throw new ApiError(message, {
        httpStatus: response.status,
        errcode: (data as { errcode?: number }).errcode,
        payload: data,
      })
    }

    // Check iLink business-level errors (ret !== 0 or errcode !== 0)
    const ret = (data as { ret?: number }).ret
    const errcode = (data as { errcode?: number }).errcode
    if ((typeof ret === 'number' && ret !== 0) || (typeof errcode === 'number' && errcode !== 0)) {
      const code = errcode ?? ret ?? 0
      const errmsg = (data as { errmsg?: string }).errmsg ?? `API error ret=${ret} errcode=${errcode}`
      throw new ApiError(errmsg, {
        httpStatus: response.status,
        errcode: code,
        payload: data,
      })
    }

    // Extract response headers
    const responseHeaders: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value
    })

    return {
      status: response.status,
      headers: responseHeaders,
      data: data as T,
      raw: response,
    }
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '') + '/'
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

export { isAbortError }
