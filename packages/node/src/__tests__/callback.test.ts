const fetcher = jest.fn()
jest.mock('../lib/fetch', () => ({ fetch: fetcher }))

import { createError, createSuccess } from './test-helpers/factories'
import { createTestAnalytics } from './test-helpers/create-test-analytics'
import { Context } from '../app/context'

describe('Callback behavior', () => {
  beforeEach(() => {
    fetcher.mockReturnValue(createSuccess())
  })

  it('should handle success', async () => {
    const ajs = createTestAnalytics({ maxEventsInBatch: 1 })
    const ctx = await new Promise<Context>((resolve, reject) =>
      ajs.track(
        {
          anonymousId: 'bar',
          event: 'event name',
        },
        (err, ctx) => {
          if (err) reject('test fail')
          resolve(ctx!)
        }
      )
    )
    expect(ctx.event.event).toBe('event name')
    expect(ctx.event.anonymousId).toBe('bar')
  })

  it('should handle errors', async () => {
    fetcher.mockReturnValue(createError())
    const ajs = createTestAnalytics({ maxEventsInBatch: 1 })
    const [err, ctx] = await new Promise<[any, Context]>((resolve) =>
      ajs.track(
        {
          anonymousId: 'bar',
          event: 'event name',
        },
        (err, ctx) => {
          resolve([err!, ctx!])
        }
      )
    )
    expect(ctx.event.event).toBe('event name')
    expect(ctx.event.anonymousId).toBe('bar')
    expect(err).toEqual(new Error('[404] Not Found'))
  })

  it('should report an event that is too big to the callback and the error listener', async () => {
    const ajs = createTestAnalytics({ maxEventsInBatch: 1 })
    const onError = jest.fn()
    const onTrack = jest.fn()
    ajs.on('error', onError)
    ajs.on('track', onTrack)

    const drained = new Promise<void>((resolve) => ajs.once('drained', resolve))

    const callbackArgs = await new Promise<unknown[]>((resolve) =>
      ajs.track(
        {
          anonymousId: 'bar',
          event: 'event name',
          properties: { text: 'x'.repeat(32 * 1024) },
        },
        (...args) => resolve(args)
      )
    )
    await drained

    const reason = new Error('Event exceeds maximum event size of 32 KB')
    expect(callbackArgs).toEqual([reason, expect.any(Context)])
    expect(onError).toHaveBeenCalledWith({
      code: 'delivery_failure',
      reason,
      ctx: expect.any(Context),
    })
    expect(onTrack).not.toHaveBeenCalled()
  })
})
