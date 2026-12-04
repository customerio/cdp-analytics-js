import { Analytics } from '../../../core/analytics'
import { pageEnrichment } from '../../page-enrichment'
import { CustomerioSettings } from '../../customerio'
import { InAppEvents, InAppPlugin, InAppPluginSettings, InboxEvents } from '../'
import Gist from 'customerio-gist-web'

describe('Customer.io In-App Plugin', () => {
  let analytics: Analytics
  let gistMessageShown: Function
  let gistMessageAction: Function
  let gistMessageDismissed: Function
  let gistInboxMessageAction: Function
  let gistEventDispatched: Function

  beforeEach(async () => {
    if (typeof analytics !== 'undefined') {
      analytics.reset()
    }

    jest.resetAllMocks()
    jest.restoreAllMocks()

    Gist.setup = jest.fn()
    Gist.clearUserToken = jest.fn()
    Gist.setUserToken = jest.fn()
    Gist.setCurrentRoute = jest.fn()
    Gist.setCustomAttribute = jest.fn()
    Gist.clearCustomAttributes = jest.fn()
    Gist.events = {
      on: jest.fn((name: string, cb: Function) => {
        if (name === 'messageShown') {
          gistMessageShown = cb
        } else if (name === 'messageAction') {
          gistMessageAction = cb
        } else if (name === 'messageDismissed') {
          gistMessageDismissed = cb
        } else if (name === 'inboxMessageAction') {
          gistInboxMessageAction = cb
        } else if (name === 'eventDispatched') {
          gistEventDispatched = cb
        }
      }),
      off: jest.fn(),
      dispatch: jest.fn(),
    } as unknown as typeof Gist.events

    const options: CustomerioSettings = { apiKey: 'foo' }
    analytics = new Analytics({ writeKey: options.apiKey })

    await analytics.register(
      InAppPlugin({ siteId: 'siteid' } as InAppPluginSettings),
      pageEnrichment
    )
  })

  it('should setup gist with defaults', async () => {
    expect(Gist.setup).toBeCalledTimes(1)
    expect(Gist.setup).toBeCalledWith({
      env: 'prod',
      logging: undefined,
      siteId: 'siteid',
    })
    // We should clear old gist tokens on setup if we're anonymous
    expect(Gist.clearUserToken).toBeCalledTimes(1)
  })

  it('passes endpoints to gist-web for a site behind a reverse proxy', async () => {
    const endpoints = {
      queue: 'https://cio.example.com/consumer',
      realtime: 'https://cio.example.com/realtime',
      renderer: 'https://cio.example.com/renderer',
    }

    analytics = new Analytics({ writeKey: 'foo' })
    await analytics.register(
      InAppPlugin({ siteId: 'siteid', endpoints }),
      pageEnrichment
    )

    expect(Gist.setup).toHaveBeenLastCalledWith({
      env: 'prod',
      logging: undefined,
      siteId: 'siteid',
      endpoints,
    })
  })

  it('should set gist route on page()', async () => {
    await analytics.page('testpage')
    expect(Gist.setCurrentRoute).toBeCalledWith('testpage')
  })

  it('should set gist userToken on identify()', async () => {
    await analytics.identify('testuser@customer.io')
    expect(Gist.setUserToken).toBeCalledTimes(1)
    expect(Gist.setUserToken).toBeCalledWith('testuser@customer.io')
  })

  it('should clear gist userToken on reset()', async () => {
    // Once during setup
    expect(Gist.clearUserToken).toBeCalledTimes(1)

    await analytics.identify('testuser@customer.io')
    expect(Gist.setUserToken).toBeCalledTimes(1)
    expect(Gist.setUserToken).toBeCalledWith('testuser@customer.io')

    await analytics.reset()

    // Once after reset()
    expect(Gist.clearUserToken).toBeCalledTimes(2)
  })

  it('should clear custom attributes on reset()', async () => {
    // First track an event to generate an anonymousId
    await analytics.track('test event')
    await analytics.identify('testuser@customer.io')

    await analytics.reset()

    expect(Gist.clearUserToken).toBeCalledTimes(2) // Once during setup, once during reset
    expect(Gist.clearCustomAttributes).toBeCalledTimes(2)
    // After reset, a new anonymousId should be set (we don't check the specific value since it may change during reset)
    expect(Gist.setCustomAttribute).toHaveBeenCalledWith(
      'cio_anonymous_id',
      expect.any(String)
    )
  })

  it('should set anonymousId custom attribute immediately when plugin loads if available', async () => {
    // Track an event before registering the plugin to generate an anonymousId
    await analytics.track('test event')
    const anonymousId = analytics.user().anonymousId()

    // Reset analytics to clear the plugin
    analytics.reset()
    // Re-register the plugin
    await analytics.register(
      InAppPlugin({ siteId: 'siteid' } as InAppPluginSettings),
      pageEnrichment
    )

    // Should have set the anonymousId custom attribute during plugin load
    expect(Gist.setCustomAttribute).toBeCalledWith(
      'cio_anonymous_id',
      anonymousId
    )
  })

  it('should trigger journey event for open', async () => {
    const spy = jest.spyOn(analytics, 'track')
    gistMessageShown({
      properties: {
        gist: {
          campaignId: 'testcampaign',
        },
      },
    })
    expect(spy).toBeCalledWith('Report Delivery Event', {
      deliveryId: 'testcampaign',
      metric: 'opened',
    })
  })

  it('should trigger journey event for non-dismiss click', async () => {
    const spy = jest.spyOn(analytics, 'track')
    gistMessageAction({
      message: {
        properties: {
          messageId: 'a-test-in-app',
          gist: {
            campaignId: 'testcampaign',
          },
        },
      },
      action: 'action value',
      name: 'action name',
    })
    expect(spy).toBeCalledWith('Report Delivery Event', {
      deliveryId: 'testcampaign',
      metric: 'clicked',
      actionName: 'action name',
      actionValue: 'action value',
    })
  })

  it('should not trigger journey event for dismiss click', async () => {
    const spy = jest.spyOn(analytics, 'track')
    gistMessageAction({
      message: {
        properties: {
          messageId: 'a-test-in-app',
          gist: {
            campaignId: 'testcampaign',
          },
        },
      },
      action: 'gist://close',
      name: 'action name',
    })
    expect(spy).toHaveBeenCalledTimes(0)
  })

  it('should trigger journeys event for analytics:track', async () => {
    const spy = jest.spyOn(analytics, 'track')
    gistEventDispatched({
      name: 'analytics:track',
      payload: {
        event: 'test-event',
        properties: {
          attr1: 'val1',
          attr2: 'val2',
        },
      },
    })
    expect(spy).toBeCalledWith(
      'test-event',
      {
        attr1: 'val1',
        attr2: 'val2',
      },
      undefined
    )
  })

  describe('Inbox message actions', () => {
    it('should trigger journey opened event for inbox message open', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistInboxMessageAction({
        message: {
          deliveryId: 'test-delivery',
        },
        action: 'opened',
      })
      expect(spy).toBeCalledWith('Report Delivery Event', {
        deliveryId: 'test-delivery',
        metric: 'opened',
      })
    })

    it('should trigger journey clicked event for inbox message click', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistInboxMessageAction({
        message: {
          deliveryId: 'test-delivery',
        },
        action: 'clicked',
        actionConfig: {
          behavior: 'openUrl',
          name: 'button-name',
          action: 'https://example.com',
        },
      })
      expect(spy).toBeCalledWith('Report Delivery Event', {
        deliveryId: 'test-delivery',
        metric: 'clicked',
        actionName: 'button-name',
        actionValue: 'https://example.com',
      })
    })

    it('should trigger journey clicked event for inbox dismiss click with name', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistInboxMessageAction({
        message: {
          deliveryId: 'test-delivery',
        },
        action: 'clicked',
        actionConfig: {
          behavior: 'dismiss',
          name: 'close-button',
        },
      })
      expect(spy).toBeCalledWith('Report Delivery Event', {
        deliveryId: 'test-delivery',
        metric: 'clicked',
        actionName: 'close-button',
        actionValue: undefined,
      })
    })

    it('should trigger journey clicked event for inbox click without name', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistInboxMessageAction({
        message: {
          deliveryId: 'test-delivery',
        },
        action: 'clicked',
        actionConfig: {
          behavior: 'openUrl',
          action: 'https://example.com',
        },
      })
      expect(spy).toBeCalledWith('Report Delivery Event', {
        deliveryId: 'test-delivery',
        metric: 'clicked',
        actionName: undefined,
        actionValue: 'https://example.com',
      })
    })

    it('should not trigger journey event for inbox dismiss without name', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistInboxMessageAction({
        message: {
          deliveryId: 'test-delivery',
        },
        action: 'clicked',
        actionConfig: {
          behavior: 'dismiss',
        },
      })
      expect(spy).toHaveBeenCalledTimes(0)
    })

    it('should trigger journey clicked event for inbox click without actionConfig', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistInboxMessageAction({
        message: {
          deliveryId: 'test-delivery',
        },
        action: 'clicked',
      })
      expect(spy).toBeCalledWith('Report Delivery Event', {
        deliveryId: 'test-delivery',
        metric: 'clicked',
        actionName: undefined,
        actionValue: undefined,
      })
    })

    it('should not trigger journey event for inbox click without deliveryId', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistInboxMessageAction({
        message: {
          deliveryId: '',
        },
        action: 'clicked',
        actionConfig: {
          behavior: 'openUrl',
          name: 'button-name',
          action: 'https://example.com',
        },
      })
      expect(spy).toHaveBeenCalledTimes(0)
    })
  })

  describe('Inbox message events', () => {
    let eventListener: jest.Mock
    let gistInboxMessageActionWithEvents: Function

    beforeEach(async () => {
      eventListener = jest.fn()

      const options: CustomerioSettings = { apiKey: 'foo' }
      const eventsAnalytics = new Analytics({ writeKey: options.apiKey })

      Gist.events = {
        on: jest.fn((name: string, cb: Function) => {
          if (name === 'inboxMessageAction') {
            gistInboxMessageActionWithEvents = cb
          }
        }),
        off: jest.fn(),
        dispatch: jest.fn(),
      } as unknown as typeof Gist.events

      await eventsAnalytics.register(
        InAppPlugin({
          siteId: 'siteid',
          events: eventListener,
        } as InAppPluginSettings),
        pageEnrichment
      )
    })

    it('should dispatch in-app-inbox:message-opened on inbox message open', () => {
      gistInboxMessageActionWithEvents({
        message: {
          queueId: 'inbox-msg-1',
          deliveryId: 'test-delivery',
        },
        action: 'opened',
      })

      expect(eventListener).toHaveBeenCalledWith(
        expect.objectContaining({
          type: InboxEvents.MessageOpened,
          detail: {
            messageId: 'inbox-msg-1',
            deliveryId: 'test-delivery',
          },
        })
      )
    })

    it('should dispatch in-app-inbox:message-dismissed on inbox message dismissed', () => {
      gistInboxMessageActionWithEvents({
        message: {
          queueId: 'inbox-msg-1',
          deliveryId: 'test-delivery',
        },
        action: 'dismissed',
      })

      expect(eventListener).toHaveBeenCalledWith(
        expect.objectContaining({
          type: InboxEvents.MessageDismissed,
          detail: {
            messageId: 'inbox-msg-1',
            deliveryId: 'test-delivery',
          },
        })
      )
    })

    it('should dispatch in-app-inbox:message-action on inbox click', () => {
      gistInboxMessageActionWithEvents({
        message: {
          queueId: 'inbox-msg-1',
          deliveryId: 'test-delivery',
        },
        action: 'clicked',
        actionConfig: {
          behavior: 'openUrl',
          name: 'button-name',
          action: 'https://example.com',
        },
      })

      expect(eventListener).toHaveBeenCalledWith(
        expect.objectContaining({
          type: InboxEvents.MessageAction,
          detail: {
            messageId: 'inbox-msg-1',
            deliveryId: 'test-delivery',
            action: 'https://example.com',
            name: 'button-name',
            actionName: 'button-name',
            actionValue: 'https://example.com',
          },
        })
      )
    })
  })

  describe('Anonymous', () => {
    it('should trigger content event for open', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageShown({
        properties: {
          gist: {
            broadcast: {
              broadcastIdInt: 10,
              templateId: 20,
            },
          },
        },
      })
      expect(spy).toBeCalledWith('Report Content Event', {
        actionType: 'viewed_content',
        contentId: 10,
        templateId: 20,
        contentType: 'in_app_content',
      })
    })

    it('should trigger content event for non-dismiss click', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageAction({
        message: {
          properties: {
            messageId: 'a-test-in-app',
            gist: {
              broadcast: {
                broadcastIdInt: 10,
                templateId: 20,
              },
            },
          },
        },
        action: 'action value',
        name: 'action name',
      })
      expect(spy).toBeCalledWith('Report Content Event', {
        actionType: 'clicked_content',
        contentId: 10,
        templateId: 20,
        contentType: 'in_app_content',
        actionName: 'action name',
        actionValue: 'action value',
      })
    })

    it('should not trigger content event for dismiss click', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageAction({
        message: {
          properties: {
            messageId: 'a-test-in-app',
            gist: {
              broadcast: {
                broadcastIdInt: 10,
                templateId: 20,
              },
            },
          },
        },
        action: 'gist://close',
        name: 'action name',
      })
      expect(spy).toHaveBeenCalledTimes(0)
    })

    it('should trigger content event for a user dismissal', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageDismissed({
        messageId: 'a-test-in-app',
        dismissReason: 'dismissed',
        properties: {
          gist: {
            broadcast: {
              broadcastIdInt: 10,
              templateId: 20,
            },
          },
        },
      })
      expect(spy).toBeCalledWith('Report Content Event', {
        actionType: 'dismissed_content',
        contentId: 10,
        templateId: 20,
        contentType: 'in_app_content',
      })
    })

    it.each(['snoozed', 'displaced', undefined])(
      'should not trigger content event when the hide reason is %s',
      async (dismissReason) => {
        const spy = jest.spyOn(analytics, 'track')
        gistMessageDismissed({
          messageId: 'a-test-in-app',
          dismissReason,
          properties: {
            gist: {
              broadcast: {
                broadcastIdInt: 10,
                templateId: 20,
              },
            },
          },
        })
        expect(spy).toHaveBeenCalledTimes(0)
      }
    )

    it('should not trigger content event for a campaign message dismissal', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageDismissed({
        messageId: 'a-test-in-app',
        dismissReason: 'dismissed',
        properties: {
          gist: {
            campaignId: 'testcampaign',
          },
        },
      })
      expect(spy).toHaveBeenCalledTimes(0)
    })
  })
  describe('Embedded messages', () => {
    const embedWithIds = {
      messageId: 'gist-html-1',
      embedId: 'emb_1',
      properties: { gist: { encodedMessageHtml: 'H4sIAAAA', contentId: 42, templateId: 7 } },
    }

    it('reports a view through the same content event as a broadcast', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageShown(embedWithIds)
      expect(spy).toBeCalledWith('Report Content Event', {
        actionType: 'viewed_content',
        contentId: 42,
        templateId: 7,
        contentType: 'in_app_content',
      })
      expect(spy).toBeCalledTimes(1)
    })

    it('reports a click through the same content event as a broadcast', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageAction({
        message: embedWithIds,
        action: 'https://example.com',
        name: 'cta',
      })
      expect(spy).toBeCalledWith('Report Content Event', {
        actionType: 'clicked_content',
        contentId: 42,
        templateId: 7,
        contentType: 'in_app_content',
        actionName: 'cta',
        actionValue: 'https://example.com',
      })
      expect(spy).toBeCalledTimes(1)
    })

    it('says so rather than reporting nothing when a payload carries no ids', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {})
      const spy = jest.spyOn(analytics, 'track')

      gistMessageShown({
        messageId: 'gist-html-1',
        embedId: 'emb_1',
        properties: { gist: { encodedMessageHtml: 'H4sIAAAA' } },
      })

      expect(spy).not.toBeCalled()
      expect(error).toBeCalledWith(
        expect.stringContaining('carries no contentId/templateId')
      )
      error.mockRestore()
    })

    it('reports nothing for a dismiss click', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageAction({
        message: embedWithIds,
        action: 'gist://close',
        name: 'close',
      })
      expect(spy).toHaveBeenCalledTimes(0)
    })

    it('reports a user dismissal through the same content event as a broadcast', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageDismissed({ ...embedWithIds, dismissReason: 'dismissed' })
      expect(spy).toBeCalledWith('Report Content Event', {
        actionType: 'dismissed_content',
        contentId: 42,
        templateId: 7,
        contentType: 'in_app_content',
      })
      expect(spy).toBeCalledTimes(1)
    })

    it('reports nothing when an embed is snoozed or displaced', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageDismissed({ ...embedWithIds, dismissReason: 'snoozed' })
      gistMessageDismissed({ ...embedWithIds, dismissReason: 'displaced' })
      expect(spy).toHaveBeenCalledTimes(0)
    })

    it('reports a campaign delivery when the payload carries one', async () => {
      const spy = jest.spyOn(analytics, 'track')
      gistMessageShown({
        messageId: 'gist-html-1',
        embedId: 'emb_1',
        properties: { gist: { campaignId: 'testcampaign', contentId: 42, templateId: 7 } },
      })
      expect(spy).toBeCalledWith('Report Delivery Event', {
        deliveryId: 'testcampaign',
        metric: 'opened',
      })
      expect(spy).toBeCalledTimes(1)
    })
  })

  describe('Embed-only hosts', () => {
    beforeEach(() => {
      ;(Gist as any).mountEmbeds = jest.fn(() => Promise.resolve([]))
      ;(Gist as any).embed = jest.fn(() => Promise.resolve('instance-1'))
      document.body.innerHTML = ''
    })

    async function registerEmbedOnly(
      settings: Partial<InAppPluginSettings> = {}
    ) {
      analytics = new Analytics({ writeKey: 'foo' })
      await analytics.register(
        InAppPlugin({ embedOnly: true, ...settings } as InAppPluginSettings),
        pageEnrichment
      )
    }

    it('initializes without a siteId and puts the SDK in embed-only mode', async () => {
      await registerEmbedOnly()

      expect(Gist.setup).toBeCalledWith(
        expect.objectContaining({ embedOnly: true, siteId: '' })
      )
    })

    it('mounts the embeds declared on the page', async () => {
      await registerEmbedOnly()

      expect((Gist as any).mountEmbeds).toBeCalledTimes(1)
    })

    it('exposes a programmatic embed API for hosts with no markup', async () => {
      await registerEmbedOnly()

      const payload = {
        embedId: 'emb_1',
        message: { messageId: 'gist-html-1' },
      }
      const instanceId = await (analytics as any).embed(payload)

      expect((Gist as any).embed).toBeCalledWith(payload)
      expect(instanceId).toBe('instance-1')
    })

    it('re-scans for payload blocks on page(), for apps that render them late', async () => {
      await registerEmbedOnly()
      expect((Gist as any).mountEmbeds).toBeCalledTimes(1)

      // What a single-page app does: new markup, then a page() call.
      document.body.innerHTML =
        '<div data-cio-embed="emb_late"></div>' +
        '<script type="application/json" data-cio-embed-payload="emb_late">{}</script>'
      await analytics.page('/second-route')

      expect((Gist as any).mountEmbeds).toBeCalledTimes(2)
    })

    it('never lets a mounting failure reject plugin load', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => {})
      ;(Gist as any).mountEmbeds = jest.fn(() => {
        throw new Error('boom')
      })

      // A synchronous throw is evaluated before Promise.resolve, so .catch
      // alone would let it reject plugin load.
      await expect(registerEmbedOnly()).resolves.not.toThrow()
      expect(error).toBeCalledWith(
        expect.stringContaining('Failed to mount embedded messages')
      )
      error.mockRestore()
    })

  })

  describe('User JWT rejections', () => {
    let gistUserJwtRejected: Function | undefined

    beforeEach(() => {
      gistUserJwtRejected = undefined
      Gist.events = {
        on: jest.fn((name: string, cb: Function) => {
          if (name === 'userJwtRejected') {
            gistUserJwtRejected = cb
          }
        }),
        off: jest.fn(),
        dispatch: jest.fn(),
      } as unknown as typeof Gist.events
    })

    const loadPage = async (events: EventListener) => {
      const page = new Analytics({ writeKey: 'foo' })
      await page.register(
        InAppPlugin({ siteId: 'siteid', events } as InAppPluginSettings)
      )
      return page
    }

    it("delivers gist-web's userJwtRejected to the events listener with its reason", async () => {
      const events = jest.fn()
      await loadPage(events)

      gistUserJwtRejected!({ reason: 'expired' })

      expect(events).toHaveBeenCalledTimes(1)
      const event = events.mock.calls[0][0] as CustomEvent
      expect(event.type).toBe(InAppEvents.UserJwtRejected)
      expect(event.type).toBe('in-app:user-jwt-rejected')
      expect(event.detail).toEqual({ reason: 'expired' })
    })

    it('delivers a rejection that arrives while the plugin syncs the user at load', async () => {
      // gist-web's first request leaves inside setup(), so its rejection can be
      // handled while the load-time sync is still waiting on gist-web. The
      // visitor isn't identified, so that sync is a clearUserToken() call.
      Gist.clearUserToken = jest.fn(async () => {
        gistUserJwtRejected?.({ reason: 'missing' })
      })
      const events = jest.fn()

      await loadPage(events)

      expect(events).toHaveBeenCalledTimes(1)
      expect((events.mock.calls[0][0] as CustomEvent).detail).toEqual({
        reason: 'missing',
      })
    })
  })
})
