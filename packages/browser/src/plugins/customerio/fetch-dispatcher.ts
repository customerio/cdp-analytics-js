import { fetch } from '../../lib/fetch'

/**
 * Sends one request. The promise rejects when the request should be sent
 * again: on a network error or a retryable status (see `isRetryableStatus`).
 * Batching dispatchers resolve before the request is made, so they report
 * those failures for each event through `onRetry` instead.
 */
export type Dispatcher = (
  url: string,
  body: object,
  onRetry?: () => void,
  userJwt?: string
) => Promise<unknown>

export type StandardDispatcherConfig = {
  keepalive?: boolean
}

/**
 * Server errors, request timeouts and rate limiting are worth sending again.
 * Other 4xx statuses mean the API refused the request, so a resend would fail
 * the same way.
 */
export function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429
}

/**
 * The request for one upload. The user JWT goes in a header, except on a
 * keepalive request, which may outlive the page: there it goes in the body,
 * as for a beacon, so the request needs no CORS preflight.
 */
export function upload(
  body: object,
  keepalive?: boolean,
  userJwt?: string
): RequestInit {
  const headers: Record<string, string> = { 'Content-Type': 'text/plain' }
  if (userJwt && !keepalive) headers['X-CIO-User-JWT'] = userJwt
  return {
    keepalive,
    headers,
    method: 'post',
    body: JSON.stringify(userJwt && keepalive ? { ...body, userJwt } : body),
  }
}

export default function (config?: StandardDispatcherConfig): {
  dispatch: Dispatcher
} {
  function dispatch(
    url: string,
    body: object,
    _onRetry?: () => void,
    userJwt?: string
  ): Promise<unknown> {
    return fetch(url, upload(body, config?.keepalive, userJwt)).then((res) => {
      if (isRetryableStatus(res.status)) {
        throw new Error(`Retryable response from server: ${res.status}`)
      }
      return res
    })
  }

  return {
    dispatch,
  }
}
