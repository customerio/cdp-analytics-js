import { Analytics } from '../../core/analytics'
import { Context } from '../../core/context'
import { Plugin } from '../../core/plugin'
import { hasQueryString } from '../../core/query-string'

import {
  InAppEvents,
  InboxEvents,
  JourneysEvents,
  newEvent,
  allEvents,
  ContentType,
} from './events'
import Gist, {
  type GistConfig,
  type ColorScheme,
  type EmbedPayload,
  type GistEndpoints,
} from 'customerio-gist-web'
import {
  pendingUserJwts,
  pendingUserJwtCatchUps,
  signIn,
  userJwtFor,
  userJwtRejectedEvent,
} from '../../core/analytics/pending-user-jwt'
import type { InboxAPI, InboxMessage, GistInboxMessage, InboxActionConfig, InboxMessageActionParams } from './inbox_messages'
import { createInboxAPI } from './inbox_messages'

export { InAppEvents, InboxEvents }
export type { InboxAPI, InboxMessage, ColorScheme, GistEndpoints }

export type InAppPluginSettings = {
  siteId?: string
  events?: EventListenerOrEventListenerObject | null

  _env?: GistConfig['env']
  _logging?: GistConfig['logging']

  anonymousInApp?: boolean
  enabled?: boolean
  /**
   * Set by a host that only places embedded messages — a landing-page snippet,
   * typically. The SDK then renders the embeds declared on the page and starts
   * none of the delivery machinery: no user queue, SSE, guest session or inbox.
   * Leave unset for a workspace that also receives in-app messages, so both
   * work on the same page.
   */
  embedOnly?: boolean
  /**
   * Controls the color scheme for in-app messages.
   * - `'default'` — always use light mode
   * - `'system'` — follow the user's OS-level color scheme preference
   * - `'auto'` — detect the color scheme from the page and react to live changes
   *
   * Defaults to `'default'` (light) when not specified.
   */
  colorScheme?: GistConfig['colorScheme']
  /**
   * Sends in-app traffic through a reverse proxy on the site's own domain.
   * Each URL replaces one of Customer.io's in-app hosts:
   * - `queue` — the message queue, such as `https://cio.example.com/consumer`
   * - `realtime` — the realtime stream, such as `https://cio.example.com/realtime`
   * - `renderer` — the renderer that draws each message, such as
   *   `https://cio.example.com/renderer`, with no version: the SDK adds it
   *
   * Each URL left out keeps Customer.io's host. The proxy has to keep the
   * renderer's frames on its own host, as `GistEndpoints['renderer']`
   * describes. Messages built in the legacy in-app editor still load from
   * Customer.io directly. Fonts and images a message links keep loading from
   * their own hosts.
   */
  endpoints?: GistConfig['endpoints']
}

/**
 * Mounts the embeds the page declares, and cannot fail the caller: mounting is
 * best-effort page content, and nothing it does should be able to reject
 * analytics.load. Both arms are needed — a synchronous throw is evaluated
 * before Promise.resolve, so .catch alone would not see it.
 *
 * Deliberately not awaited: the SDK waits for each container to appear, which
 * must not hold up analytics.load.
 */
function mountEmbedsSafely(): void {
  const failed = (error: unknown) =>
    _error(`Failed to mount embedded messages: ${String(error)}`)
  try {
    Promise.resolve(Gist.mountEmbeds()).catch(failed)
  } catch (error) {
    failed(error)
  }
}

/**
 * Reporting identity for content that belongs to no campaign — an anonymous
 * broadcast, or an embed the page supplied. Both report as the same content
 * event through the same call: the pipeline requires an integer contentId and
 * templateId (services core/batch/batch.go), so an embed payload has to carry
 * them exactly as a broadcast does.
 *
 * Says so when they are incomplete rather than resolving quietly: such an
 * event is accepted at the edge and dropped by the consumer, which is silent
 * from here, so the metric would otherwise simply never appear.
 */
function resolveContentIds(message: any): {
  contentId?: number
  templateId?: number
} {
  const gist = message?.properties?.gist
  const broadcast = gist?.broadcast
  const ids = broadcast
    ? {
        contentId: broadcast.broadcastIdInt || broadcast.broadcastId,
        templateId: broadcast.templateId,
      }
    : { contentId: gist?.contentId, templateId: gist?.templateId }

  if (message?.embedId && !(ids.contentId && ids.templateId)) {
    _error(
      `Embedded message ${message.embedId} carries no contentId/templateId, so its events cannot be reported.`
    )
  } else if (ids.contentId && !ids.templateId) {
    _error(
      `Content event for contentId ${ids.contentId} has no templateId; the pipeline requires both and will drop it.`
    )
  }

  return ids
}

if (hasQueryString('cio_debug_session', 'true')) {
  Gist.setupDebugOverlay?.()
}

export function InAppPlugin(settings: InAppPluginSettings): Plugin {
  let _analytics: Analytics
  let _gistLoaded = false
  let _pluginLoaded = false
  const _eventTarget: EventTarget = new EventTarget()

  /**
   * Gives gist-web the page's JWT, and never throws, since a throw here fails
   * the whole SDK load. When an older gist-web loaded first, gist-web hands
   * this plugin that copy (`window.Gist`), which has no setUserJwt.
   */
  async function handOverUserJwt(jwt: string | null): Promise<void> {
    try {
      await Gist.setUserJwt(jwt)
    } catch (error) {
      _error(`Failed to hand over the user JWT: ${String(error)}`)
    }
  }

  // Attached as soon as Gist.setup() resolves, before the load-time user sync
  // awaits gist-web: the first queue request leaves inside setup(), and
  // gist-web reports each JWT's rejection only once.
  function listenForUserJwtRejections() {
    if (!settings.events) return

    _eventTarget.addEventListener(InAppEvents.UserJwtRejected, settings.events)
    // gist-web and the Pipelines API can both refuse the signed-in user's
    // JWT, which the listener hears about once.
    let reported: string | undefined
    const report = (rejection: any): void => {
      const jwt = userJwtFor(_analytics, _analytics.user().id())
      if (jwt && jwt === reported) return
      reported = jwt
      _eventTarget.dispatchEvent(
        newEvent(InAppEvents.UserJwtRejected, { reason: rejection?.reason })
      )
    }
    Gist.events.on('userJwtRejected', report)
    // The Pipelines API's rejections reach the same listener.
    _analytics.on(userJwtRejectedEvent, report)
  }

  async function setAnonymousId() {
    const anonymousId = _analytics.user().anonymousId()
    if (anonymousId) {
      await Gist.setCustomAttribute('cio_anonymous_id', anonymousId)
    }
  }

  function attachListeners() {
    if (!_gistLoaded || _pluginLoaded) return

    _analytics.on('reset', reset)

    if (settings.events) {
      allEvents.forEach((event) => {
        _eventTarget.addEventListener(
          event,
          settings?.events as EventListenerOrEventListenerObject
        )
      })
      Gist.events.on('messageError', (message: any) => {
        _eventTarget.dispatchEvent(
          newEvent(InAppEvents.MessageError, {
            messageId: message.messageId,
            deliveryId: message.properties?.gist?.campaignId,
          })
        )
      })
    }

    Gist.events.on('messageDismissed', (message: any) => {
      const deliveryId: string = message?.properties?.gist?.campaignId
      if (settings.events) {
        _eventTarget.dispatchEvent(
          newEvent(InAppEvents.MessageDismissed, {
            messageId: message?.messageId,
            deliveryId: deliveryId,
          })
        )
      }
      // The SDK fires messageDismissed for every removal and carries the
      // reason; only the visitor closing the message meters as dismissed. The
      // reason is required rather than defaulted, so an SDK that predates it
      // (which fired this for snoozes and displacements too) cannot overcount.
      if (message?.dismissReason !== 'dismissed') {
        return
      }
      // A campaign-delivered message has no dismissed delivery metric; only
      // anonymous broadcasts and embeds meter dismissals, as content events.
      if (typeof deliveryId !== 'undefined' && deliveryId !== '') {
        return
      }
      const { contentId, templateId } = resolveContentIds(message)
      if (contentId) {
        void _analytics.track(JourneysEvents.Content, {
          actionType: JourneysEvents.DismissedContent,
          contentId: contentId,
          templateId: templateId,
          contentType: ContentType,
        })
      }
    })

    Gist.events.on('messageShown', (message: any) => {
      const deliveryId: string = message?.properties?.gist?.campaignId
      if (settings.events) {
        _eventTarget.dispatchEvent(
          newEvent(InAppEvents.MessageOpened, {
            messageId: message?.messageId,
            deliveryId: deliveryId,
            message: {
              dismiss: function () {
                void Gist.dismissMessage(message?.instanceId)
              },
            },
          })
        )
      }
      if (typeof deliveryId !== 'undefined' && deliveryId !== '') {
        void _analytics.track(JourneysEvents.Metric, {
          deliveryId: deliveryId,
          metric: JourneysEvents.Opened,
        })
        return
      }
      const { contentId, templateId } = resolveContentIds(message)
      if (contentId) {
        void _analytics.track(JourneysEvents.Content, {
          actionType: JourneysEvents.ViewedContent,
          contentId: contentId,
          templateId: templateId,
          contentType: ContentType,
        })
      }
    })

    Gist.events.on('inboxMessageAction', (event: unknown) => {
      const params = event as InboxMessageActionParams
      if (params?.message && params?.action) {
        if (settings.events) {
          const { message, action, actionConfig } = params
          if (action === 'opened') {
            _eventTarget.dispatchEvent(
              newEvent(InboxEvents.MessageOpened, {
                messageId: message.queueId,
                deliveryId: message.deliveryId,
              })
            )
          } else if (action === 'dismissed') {
            _eventTarget.dispatchEvent(
              newEvent(InboxEvents.MessageDismissed, {
                messageId: message.queueId,
                deliveryId: message.deliveryId,
              })
            )
          } else if (action === 'clicked') {
            _eventTarget.dispatchEvent(
              newEvent(InboxEvents.MessageAction, {
                messageId: message.queueId,
                deliveryId: message.deliveryId,
                action: actionConfig?.action,
                name: actionConfig?.name,
                actionName: actionConfig?.name,
                actionValue: actionConfig?.action,
              })
            )
          }
        }

        _handleInboxMessageAction(
          _analytics,
          params.message,
          params.action,
          params.actionConfig
        )
      }
    })

    Gist.events.on('messageAction', (params: any) => {
      const deliveryId: string = params?.message?.properties?.gist?.campaignId
      if (settings.events) {
        _eventTarget.dispatchEvent(
          newEvent(InAppEvents.MessageAction, {
            messageId: params.message.messageId,
            deliveryId: deliveryId,
            action: params.action,
            name: params.name,
            actionName: params.name,
            actionValue: params.action,
            message: {
              dismiss: function () {
                void Gist.dismissMessage(params.message.instanceId)
              },
            },
          })
        )
      }
      if (params.action === 'gist://close') {
        return
      }
      if (typeof deliveryId !== 'undefined' && deliveryId !== '') {
        void _analytics.track(JourneysEvents.Metric, {
          deliveryId: deliveryId,
          metric: JourneysEvents.Clicked,
          actionName: params.name,
          actionValue: params.action,
        })
        return
      }
      const { contentId, templateId } = resolveContentIds(params?.message)
      if (contentId) {
        void _analytics.track(JourneysEvents.Content, {
          actionType: JourneysEvents.ClickedContent,
          contentId: contentId,
          templateId: templateId,
          contentType: ContentType,
          actionName: params.name,
          actionValue: params.action,
        })
      }
    })

    Gist.events.on('eventDispatched', (gistEvent: any) => {
      if (gistEvent.name === 'analytics:track') {
        const trackEventName: string = gistEvent.payload?.event
        if (typeof trackEventName === 'undefined' || trackEventName === '') {
          return
        }
        void _analytics.track(
          trackEventName,
          gistEvent.payload?.properties,
          gistEvent.payload?.options
        )
      }
    })
  }

  function page(ctx: Context): Context {
    if (!_pluginLoaded) return ctx

    const page: string =
      ctx.event?.properties?.name ?? ctx.event?.properties?.url
    if (typeof page === 'string' && page.length > 0) {
      void Gist.setCurrentRoute(page)
    }

    // Payload blocks are scanned once when the plugin loads, so an app that
    // renders embed markup client-side would never be noticed. page() is the
    // signal such an app already sends on navigation, and re-scanning is cheap:
    // one querySelectorAll, and embeds already on screen are skipped.
    mountEmbedsSafely()

    return ctx
  }

  async function reset(ctx: Context): Promise<Context> {
    await Gist.clearUserToken()
    await Gist.clearCustomAttributes()
    await setAnonymousId()
    return ctx
  }

  async function syncUserToken(ctx: Context): Promise<Context> {
    if (!_gistLoaded) return ctx

    const user = _analytics.user().id()
    if (typeof user === 'string' && user.length > 0) {
      await Gist.setUserToken(user)
    } else {
      await Gist.clearUserToken()
    }
    return ctx
  }

  const customerio: Plugin = {
    name: 'Customer.io In-App Plugin',
    type: 'before',
    version: '0.0.1',
    isLoaded: (): boolean => _pluginLoaded,
    load: async (ctx: Context, instance: Analytics) => {
      _analytics = instance

      // An embed-only host has no queue to authenticate against, so it can run
      // without a siteId — the workspace supplies one only when in-app
      // messaging is enabled for it.
      if (
        !settings.embedOnly &&
        (settings.siteId == null || settings.siteId === '')
      ) {
        _error("siteId is required. Can't initialize.")
        return ctx
      }

      await setAnonymousId()

      // An embed-only host signs nobody in, and gist-web would store a JWT it
      // gets before setup without letting this page clear it afterwards, so
      // the JWT stays with the SDK there. Elsewhere, the page's JWT goes to
      // gist-web before setup, so its first request carries it, counting the
      // calls made while plugins loaded. Calls from here on go straight to
      // gist-web.
      let pendingUserJwt: string | null | undefined
      if (!settings.embedOnly) {
        pendingUserJwtCatchUps.get(instance)?.()
        pendingUserJwtCatchUps.delete(instance)
        pendingUserJwt = pendingUserJwts.get(instance)
        pendingUserJwts.delete(instance)
        instance.setUserJwt = (jwt: string | null): void => {
          signIn(instance, jwt)
          void handOverUserJwt(jwt)
        }
        if (pendingUserJwt !== undefined) {
          await handOverUserJwt(pendingUserJwt)
        }
      }

      await Gist.setup({
        siteId: settings.siteId ?? '',
        env: settings._env ? settings._env : 'prod',
        logging: settings._logging,
        useAnonymousSession: settings.anonymousInApp,
        colorScheme: settings.colorScheme,
        embedOnly: settings.embedOnly,
        endpoints: settings.endpoints,
      })
      _gistLoaded = true
      listenForUserJwtRejections()

      // For a visitor not identified yet, this sync signs out whoever gist-web
      // had stored, along with the JWT handed over before setup, so that JWT
      // goes back. For an identified visitor, gist-web already holds it and
      // the hand-over changes nothing. The visitor's identify() replays after
      // load, and gist-web keeps the JWT's person as the user.
      await syncUserToken(ctx)
      if (pendingUserJwt != null) {
        await handOverUserJwt(pendingUserJwt)
      }
      attachListeners()
      ;(instance as any).inbox = (...topics: string[]): InboxAPI => {
        if (!_pluginLoaded) {
          throw new Error(
            'Customer.io In-App Plugin is not loaded yet. Ensure the plugin is initialized before calling inbox().'
          )
        }
        return createInboxAPI(instance, Gist, topics)
      }
      ;(instance as any).embed = async (
        payload: EmbedPayload
      ): Promise<string | null> => Gist.embed(payload)
      _pluginLoaded = true

      // Listeners are already attached, so the view each embed reports on
      // render is captured.
      mountEmbedsSafely()

      return Promise.resolve()
    },
    identify: syncUserToken,
    page: page,
    unload: () => {
      if (settings.events) {
        allEvents.forEach((event) => {
          _eventTarget.removeEventListener(
            event,
            settings?.events as EventListenerOrEventListenerObject
          )
        })
      }
    },
  }

  return customerio
}

function _handleInboxMessageAction(
  analyticsInstance: Analytics,
  message: GistInboxMessage,
  action: InboxMessageActionParams['action'],
  actionConfig?: InboxActionConfig
) {
  const deliveryId = message?.deliveryId
  if (typeof deliveryId === 'undefined' || deliveryId === '') {
    return
  }

  if (action === 'opened') {
    void analyticsInstance.track(JourneysEvents.Metric, {
      deliveryId: deliveryId,
      metric: JourneysEvents.Opened,
    })
    return
  }

  if (action === 'clicked') {
    if (actionConfig?.behavior === 'dismiss' && !actionConfig?.name) {
      return
    }
    void analyticsInstance.track(JourneysEvents.Metric, {
      deliveryId: deliveryId,
      metric: JourneysEvents.Clicked,
      actionName: actionConfig?.name,
      actionValue: actionConfig?.action,
    })
  }
}

function _error(msg: string) {
  console.error(`[Customer.io In-App Plugin] ${msg}`)
}
