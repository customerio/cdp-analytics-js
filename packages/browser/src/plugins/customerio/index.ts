import { Facade } from '@segment/facade'
import { Analytics } from '../../core/analytics'
import {
  userJwtEvent,
  userJwtFor,
  userJwtRejectedEvent,
} from '../../core/analytics/pending-user-jwt'
import { LegacySettings } from '../../browser'
import { isOffline } from '../../core/connection'
import { Context } from '../../core/context'
import { Plugin } from '../../core/plugin'
import { PriorityQueue } from '../../lib/priority-queue'
import { PersistedPriorityQueue } from '../../lib/priority-queue/persisted'
import { toFacade } from '../../lib/to-facade'
import batch, { BatchingDispatchConfig } from './batched-dispatcher'
import standard, {
  isRetryableStatus,
  StandardDispatcherConfig,
} from './fetch-dispatcher'
import { normalize } from './normalize'
import { scheduleFlush } from './schedule-flush'
import {
  acceptDevice,
  deviceDeliveryEvent,
  finalizeDevice,
  isDeviceEvent,
} from './device-delivery'
import { deviceSupersession } from './device-supersession'

type DeliveryStrategy =
  | {
      strategy?: 'standard'
      config?: StandardDispatcherConfig
    }
  | {
      strategy?: 'batching'
      config?: BatchingDispatchConfig
    }

export type CustomerioSettings = {
  apiKey: string
  apiHost?: string
  protocol?: 'http' | 'https'

  addBundledMetadata?: boolean
  unbundledIntegrations?: string[]
  bundledConfigIds?: string[]
  unbundledConfigIds?: string[]

  maybeBundledConfigIds?: Record<string, string[]>

  deliveryStrategy?: DeliveryStrategy
}

type JSON = ReturnType<Facade['json']>

// How many events refused for their user JWT wait for the next one.
const MAX_HELD = 100

function onAlias(analytics: Analytics, json: JSON): JSON {
  const user = analytics.user()
  json.previousId =
    json.previousId ?? json.from ?? user.id() ?? user.anonymousId()
  json.userId = json.userId ?? json.to
  delete json.from
  delete json.to
  return json
}

export function customerio(
  analytics: Analytics,
  settings?: CustomerioSettings,
  integrations?: LegacySettings['integrations']
): Plugin {
  // Attach `pagehide` before buffer is created so that inflight events are added
  // to the buffer before the buffer persists events in its own `pagehide` handler.
  window.addEventListener('pagehide', () => {
    buffer.push(...Array.from(inflightEvents), ...held.splice(0))
    inflightEvents.clear()
  })

  const buffer = analytics.options.disableClientPersistence
    ? new PriorityQueue<Context>(analytics.queue.queue.maxAttempts, [])
    : new PersistedPriorityQueue(
        analytics.queue.queue.maxAttempts,
        `dest-Customer.io-Data-Pipelines`
      )

  const supersession = deviceSupersession()
  const inflightEvents = new Set<Context>()
  // Events the API refused for their user JWT, waiting for the next one,
  // and the JWTs it refused ('' for a missing one), each reported once.
  const held: Context[] = []
  const rejectedJwts = new Set<string>()
  const flushing = false

  const apiHost = settings?.apiHost ?? 'cdp.customer.io/v1'
  const protocol = settings?.protocol ?? 'https'
  const remote = `${protocol}://${apiHost}`

  const deliveryStrategy = settings?.deliveryStrategy
  const client =
    deliveryStrategy?.strategy === 'batching'
      ? batch(remote, deliveryStrategy.config)
      : standard(deliveryStrategy?.config as StandardDispatcherConfig)

  // Device lifecycle calls require a real HTTP acknowledgement, even when
  // ordinary analytics events use fire-and-forget batching.
  const deviceClient = standard({ keepalive: true })

  // Queue an event the API did not accept for another attempt, with backoff,
  // up to the buffer's attempt limit.
  function retry(ctx: Context): Context {
    if (supersession.stale(ctx)) return ctx
    if (isDeviceEvent(ctx)) analytics.emit(deviceDeliveryEvent, ctx)
    if (
      !buffer.pushWithBackoff(ctx) &&
      buffer.getAttempts(ctx) > buffer.maxAttempts
    ) {
      ctx.log('debug', 'Dropped after the last delivery attempt', {
        attempts: buffer.getAttempts(ctx),
      })
    }
    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    scheduleFlush(flushing, buffer, customerio, scheduleFlush)
    return ctx
  }

  // A user's new JWT sends their held events again, within the attempt
  // limit. A JWT the API already refused is not tried again.
  analytics.on(userJwtEvent, (user: string) => {
    rejectedJwts.delete('')
    if (rejectedJwts.has(userJwtFor(analytics, user) ?? '')) return
    const mine = (ctx: Context): boolean => ctx.event.userId === user
    const released = held.filter(mine)
    held.splice(0, held.length, ...held.filter((ctx) => !mine(ctx)))
    released.forEach(retry)
  })

  // Holds an event whose JWT the API rejected, and reports each JWT once.
  function rejected(
    res: Response | undefined,
    ctx: Context,
    userJwt = ''
  ): Promise<boolean> {
    return Promise.resolve()
      .then(() => res?.status === 401 && res.json())
      .catch(() => false)
      .then((answer) => {
        if (!answer || answer.error !== 'user_jwt_rejected') return false
        // The oldest held event makes room once the limit is reached.
        if (held.push(ctx) > MAX_HELD) held.shift()
        if (!rejectedJwts.has(userJwt)) {
          rejectedJwts.add(userJwt)
          analytics.emit(userJwtRejectedEvent, { reason: answer.reason })
        }
        return true
      })
  }

  async function send(ctx: Context): Promise<Context> {
    supersession.supersede(ctx, (predicate) => {
      const analyticsRemoved = analytics.queue.queue.remove(predicate)
      // Resolve dispatch waiters for events cancelled before core delivery.
      analyticsRemoved.forEach((item) =>
        analytics.queue.emit('flush', item, false)
      )
      const removed = [
        ...buffer.remove(predicate),
        ...analyticsRemoved,
        ...Array.from(inflightEvents).filter(predicate),
      ]
      removed.forEach((item) => inflightEvents.delete(item))
      return removed
    })
    if (supersession.stale(ctx)) return ctx
    const lifecycle = isDeviceEvent(ctx)
    if (isOffline()) {
      if (lifecycle) analytics.emit(deviceDeliveryEvent, ctx)
      buffer.push(ctx)
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      scheduleFlush(flushing, buffer, customerio, scheduleFlush)
      return ctx
    }

    inflightEvents.add(ctx)

    const path = ctx.event.type.charAt(0)
    let json = toFacade(ctx.event).json()

    if (ctx.event.type === 'track') {
      delete json.traits
    }

    if (ctx.event.type === 'alias') {
      json = onAlias(analytics, json)
    }

    const body = normalize(analytics, json, settings, integrations)
    // Kept off the event, so the JWT is never persisted with a queued one.
    const userJwt = userJwtFor(analytics, (body as JSON).userId)

    return (lifecycle ? deviceClient : client)
      .dispatch(
        `${remote}/${path}`,
        body,
        // The batching dispatcher reports a failed batch after this resolves.
        () => retry(ctx),
        userJwt
      )
      .then((response) =>
        rejected(response as Response, ctx, userJwt).then((wasRejected) => {
          if (lifecycle && !wasRejected) {
            const { ok, status } = response as Response
            const terminalDelete =
              ctx.event.event === 'Device Deleted' &&
              status >= 400 &&
              status < 500 &&
              !isRetryableStatus(status)
            if (!ok && !terminalDelete)
              throw new Error('Web push device request was not accepted.')
            if (ok) acceptDevice(ctx)
            else finalizeDevice(ctx)
          }
          if (lifecycle) analytics.emit(deviceDeliveryEvent, ctx)
          return ctx
        })
      )
      .catch(() => retry(ctx))
      .finally(() => {
        inflightEvents.delete(ctx)
      })
  }

  const customerio: Plugin = {
    name: 'Customer.io Data Pipelines',
    type: 'after',
    version: '0.1.0',
    isLoaded: (): boolean => true,
    load: (): Promise<void> => Promise.resolve(),
    track: send,
    identify: send,
    page: send,
    alias: send,
    group: send,
    screen: send,
  }

  // Buffer may already have items if they were previously stored in localStorage.
  // Start flushing them immediately.
  if (buffer.todo) {
    scheduleFlush(flushing, buffer, customerio, scheduleFlush)
  }

  return customerio
}
