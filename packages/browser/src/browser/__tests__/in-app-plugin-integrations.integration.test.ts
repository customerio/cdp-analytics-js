import unfetch from 'unfetch'
import Gist from 'customerio-gist-web'
import { AnalyticsBrowser } from '..'
import { createSuccess } from '../../test-helpers/factories'

jest.mock('unfetch')

const inAppPluginName = 'Customer.io In-App Plugin'

const mockCdnWithInAppPlugin = () => {
  return jest.mocked(unfetch).mockImplementation(() =>
    createSuccess({
      integrations: {
        [inAppPluginName]: { siteId: 'cdn-site-id' },
      },
    })
  )
}

beforeEach(() => {
  mockCdnWithInAppPlugin()
  Gist.setup = jest.fn()
  Gist.clearUserToken = jest.fn()
  Gist.setUserToken = jest.fn()
  Gist.setCurrentRoute = jest.fn()
  Gist.setCustomAttribute = jest.fn()
  Gist.clearCustomAttributes = jest.fn()
  Gist.events = {
    on: jest.fn(),
    off: jest.fn(),
    dispatch: jest.fn(),
  } as unknown as typeof Gist.events
})

describe('In-App Plugin integrations option', () => {
  it('registers the In-App Plugin when CDN settings include it', async () => {
    const [analytics] = await AnalyticsBrowser.load({ writeKey: 'foo' })

    const inApp = analytics.queue.plugins.find(
      (p) => p.name === inAppPluginName
    )
    expect(inApp).toBeDefined()
    expect(Gist.setup).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'cdn-site-id' })
    )
  })

  it('does not register the In-App Plugin when integrations sets enabled: false', async () => {
    const [analytics] = await AnalyticsBrowser.load(
      { writeKey: 'foo' },
      { integrations: { [inAppPluginName]: { enabled: false } } }
    )

    const inApp = analytics.queue.plugins.find(
      (p) => p.name === inAppPluginName
    )
    expect(inApp).toBeUndefined()
    expect(Gist.setup).not.toHaveBeenCalled()
  })

  it('registers the In-App Plugin when integrations sets enabled: true', async () => {
    const [analytics] = await AnalyticsBrowser.load(
      { writeKey: 'foo' },
      { integrations: { [inAppPluginName]: { enabled: true } } }
    )

    const inApp = analytics.queue.plugins.find(
      (p) => p.name === inAppPluginName
    )
    expect(inApp).toBeDefined()
    expect(Gist.setup).toHaveBeenCalled()
  })

  it('overrides CDN settings when integrations supplies an object', async () => {
    const [analytics] = await AnalyticsBrowser.load(
      { writeKey: 'foo' },
      { integrations: { [inAppPluginName]: { siteId: 'override-site-id' } } }
    )

    const inApp = analytics.queue.plugins.find(
      (p) => p.name === inAppPluginName
    )
    expect(inApp).toBeDefined()
    expect(Gist.setup).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'override-site-id' })
    )
  })
  it('runs in embed-only mode from load options when in-app is off for the workspace', async () => {
    // CDN settings carry no in-app entry: the workspace does not use in-app
    // messaging, and the page only wants its embeds rendered.
    jest
      .mocked(unfetch)
      .mockImplementation(() => createSuccess({ integrations: {} }))

    const [analytics] = await AnalyticsBrowser.load(
      { writeKey: 'foo' },
      { integrations: { [inAppPluginName]: { embedOnly: true } } }
    )

    const inApp = analytics.queue.plugins.find(
      (p) => p.name === inAppPluginName
    )
    expect(inApp).toBeDefined()
    expect(Gist.setup).toHaveBeenCalledWith(
      expect.objectContaining({ embedOnly: true })
    )
  })

  it('keeps embed-only from load options alongside a workspace siteId', async () => {
    const [analytics] = await AnalyticsBrowser.load(
      { writeKey: 'foo' },
      { integrations: { [inAppPluginName]: { embedOnly: true } } }
    )

    const inApp = analytics.queue.plugins.find(
      (p) => p.name === inAppPluginName
    )
    expect(inApp).toBeDefined()
    expect(Gist.setup).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'cdn-site-id', embedOnly: true })
    )
  })

  it('passes endpoints from load options alongside a workspace siteId', async () => {
    const endpoints = {
      queue: 'https://cio.example.com/consumer',
      realtime: 'https://cio.example.com/realtime',
      renderer: 'https://cio.example.com/renderer',
    }

    const [analytics] = await AnalyticsBrowser.load(
      { writeKey: 'foo' },
      { integrations: { [inAppPluginName]: { endpoints } } }
    )

    const inApp = analytics.queue.plugins.find(
      (p) => p.name === inAppPluginName
    )
    expect(inApp).toBeDefined()
    expect(Gist.setup).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'cdn-site-id', endpoints })
    )
  })
})
