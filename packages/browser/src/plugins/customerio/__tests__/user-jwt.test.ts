import unfetch from 'unfetch'
import { customerio, CustomerioSettings } from '..'
import { Analytics } from '../../../core/analytics'
import * as connection from '../../../core/connection'
import { Context } from '../../../core/context'
import { Plugin } from '../../../core/plugin'
import { PriorityQueue } from '../../../lib/priority-queue'
import { pageEnrichment } from '../../page-enrichment'
import { scheduleFlush } from '../schedule-flush'

jest.mock('unfetch', () => jest.fn())
jest.mock('../schedule-flush')

const part = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

// Shaped like a signed JWT. The SDK reads its claims and never verifies it.
const jwtFor = (claims: object, signature = 'sig') =>
  [
    part({ alg: 'RS256' }),
    part({ exp: 4102444800, ...claims }),
    signature,
  ].join('.')

const ada = jwtFor({ sub: 'cio_0a1b', uid: 'ada' })
const bob = jwtFor({ sub: 'cio_0c2d', uid: 'bob' })

const respond = (status: number, body: object = {}) =>
  Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response)

const rejection = (reason: string) =>
  respond(401, { error: 'user_jwt_rejected', reason })

describe('user JWT on Pipelines uploads', () => {
  let analytics: Analytics
  let cio: Plugin

  async function setup(
    deliveryStrategy?: CustomerioSettings['deliveryStrategy'],
    persist = false
  ): Promise<void> {
    analytics = new Analytics(
      { writeKey: 'foo' },
      { retryQueue: true, disableClientPersistence: !persist }
    )
    cio = customerio(analytics, { apiKey: 'foo', deliveryStrategy }, {})
    await analytics.register(cio, pageEnrichment)
    analytics.initialized = true
  }

  type Upload = { url: string; headers: Record<string, string>; body: any }

  function uploads(): Upload[] {
    return jest.mocked(unfetch).mock.calls.map(([url, init]) => ({
      url: url as string,
      headers: init!.headers as Record<string, string>,
      body: JSON.parse(init!.body as string),
    }))
  }

  function retryQueue(): PriorityQueue<Context> {
    expect(scheduleFlush).toHaveBeenCalled()
    return jest.mocked(scheduleFlush).mock.calls[0][1]
  }

  beforeEach(() => {
    jest.resetAllMocks()
    jest.restoreAllMocks()
    jest.spyOn(connection, 'isOffline').mockReturnValue(false)
    jest.mocked(unfetch).mockImplementation(() => respond(200))
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  describe('setUserJwt signs the user in', () => {
    beforeEach(() => setup())

    test('identifies the uid without an identify() call', async () => {
      analytics.setUserJwt(ada)
      await analytics.track('event')

      expect(analytics.user().id()).toBe('ada')
      const [identify, track] = uploads()
      expect(identify.url).toMatch(/\/i$/)
      expect(identify.body.userId).toBe('ada')
      expect(track.body.userId).toBe('ada')
    })

    test('identifies the cio_ subject when the JWT has no uid', async () => {
      analytics.setUserJwt(jwtFor({ sub: 'cio_0a1b' }))
      await analytics.track('event')

      expect(analytics.user().id()).toBe('cio_0a1b')
      expect(uploads()[0].body.userId).toBe('cio_0a1b')
    })

    test('ignores a JWT whose subject is not a cio_ id', async () => {
      analytics.setUserJwt(jwtFor({ sub: 'someone', uid: 'ada' }))
      analytics.setUserJwt('not-a-jwt')
      await analytics.track('event')

      expect(analytics.user().id()).toBeNull()
      expect(uploads()).toHaveLength(1)
      expect(uploads()[0].body.userJwt).toBeUndefined()
    })

    test.each([
      ['a numeric uid', { sub: 'cio_0a1b', uid: 42 }, 'cio_0a1b'],
      ['an empty uid', { sub: 'cio_0a1b', uid: '' }, 'cio_0a1b'],
      ['an array subject', { sub: ['cio_0a1b'], uid: 'ada' }, null],
      ['a numeric subject', { sub: 1, uid: 'ada' }, null],
    ])('reads only string claims: %s', async (_name, claims, user) => {
      jest.spyOn(console, 'warn').mockImplementation(() => {})
      analytics.setUserJwt(jwtFor(claims))
      await analytics.track('event')

      expect(analytics.user().id()).toBe(user)
      await analytics.identify('carol')
      expect(analytics.user().id()).toBe(user ?? 'carol')
    })

    test.each(['constructor', '__proto__', 'toString'])(
      'sends no JWT for a user named %s who has none',
      async (name) => {
        analytics.setUserJwt(ada)
        analytics.reset()
        await analytics.identify(name)

        expect(uploads().pop()!.body.userId).toBe(name)
        expect(uploads().pop()!.body.userJwt).toBeUndefined()
      }
    )

    test('keeps the JWT of a user whose uid is an object key', async () => {
      const proto = jwtFor({ sub: 'cio_0a1b', uid: '__proto__' })
      analytics.setUserJwt(proto)
      await analytics.track('event')

      expect(uploads().map((u) => u.body.userJwt)).toEqual([proto, proto])
    })

    test('an ignored identify() still settles and calls back', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {})
      analytics.setUserJwt(ada)
      await analytics.track('event')
      const callback = jest.fn()

      const ctx = await analytics.identify('mallory', { plan: 'x' }, callback)

      expect(callback).toHaveBeenCalledWith(ctx)
      expect(ctx.event.userId).toBe('ada')
      expect(analytics.user().id()).toBe('ada')
      expect(uploads()).toHaveLength(2)
    })

    test('does not identify again for a fresh JWT of the same user', async () => {
      analytics.setUserJwt(ada)
      analytics.setUserJwt(jwtFor({ sub: 'cio_0a1b', uid: 'ada' }, 'fresh'))
      await analytics.track('event')

      expect(uploads().map((u) => u.body.type)).toEqual(['identify', 'track'])
    })

    test('waits for the SDK to load before it identifies', async () => {
      analytics.initialized = false
      analytics.setUserJwt(ada)
      expect(analytics.user().id()).toBeNull()

      analytics.initialized = true
      analytics.emit('initialize', { writeKey: 'foo' }, {})
      await analytics.track('event')

      expect(uploads().map((u) => u.body.userId)).toEqual(['ada', 'ada'])
    })

    test('identify() only updates the signed-in user', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {})
      analytics.setUserJwt(ada)

      await analytics.identify('mallory', { plan: 'stolen' })
      await analytics.identify({ plan: 'pro' })

      expect(analytics.user().id()).toBe('ada')
      expect(analytics.user().traits()).toEqual({ plan: 'pro' })
      expect(uploads().map((u) => u.body.userId)).toEqual(['ada', 'ada'])
      expect(uploads()[1].body.traits).toEqual({ plan: 'pro' })
      expect(console.warn).toHaveBeenCalledTimes(1)
    })

    test('identify() works as before after reset()', async () => {
      analytics.setUserJwt(ada)
      await analytics.track('event')
      analytics.reset()

      await analytics.identify('carol')

      expect(analytics.user().id()).toBe('carol')
      const last = uploads().pop()!
      expect(last.body.userId).toBe('carol')
      expect(last.body.userJwt).toBeUndefined()
    })
  })

  describe('standard delivery', () => {
    beforeEach(() => setup())

    test('sends the JWT in the userJwt body field of a fetch upload', async () => {
      analytics.setUserJwt(ada)
      await analytics.track('event')

      expect(uploads()).toHaveLength(2)
      uploads().forEach((upload) => expect(upload.body.userJwt).toBe(ada))
    })

    // A header of its own would make the upload a preflighted CORS request.
    test.each([
      ['standard', undefined],
      ['keepalive', { strategy: 'standard', config: { keepalive: true } }],
      ['batching', { strategy: 'batching', config: { size: 1 } }],
    ] as const)(
      'a signed %s upload has the headers of an unsigned one',
      async (_name, strategy) => {
        await setup(strategy as CustomerioSettings['deliveryStrategy'])
        await analytics.track('unsigned')
        analytics.setUserJwt(ada)
        await analytics.track('signed')

        const [unsigned, ...signed] = uploads()
        expect(signed.length).toBeGreaterThan(0)
        signed.forEach((upload) => {
          expect(upload.body.userJwt).toBe(ada)
          expect(upload.headers).toEqual(unsigned.headers)
          expect(upload.headers).toEqual({ 'Content-Type': 'text/plain' })
        })
      }
    )

    test('sends nothing extra when the page set no JWT', async () => {
      await analytics.identify('ada')

      expect(uploads()[0].headers).toEqual({ 'Content-Type': 'text/plain' })
      expect(uploads()[0].body.userJwt).toBeUndefined()
    })

    test('stops sending a JWT the page withdrew', async () => {
      analytics.setUserJwt(ada)
      await analytics.track('signed')
      analytics.setUserJwt(null)
      await analytics.track('unsigned')

      expect(uploads().pop()!.body.userJwt).toBeUndefined()
    })

    test('sends the JWT in the body of a keepalive upload', async () => {
      await setup({ strategy: 'standard', config: { keepalive: true } })
      analytics.setUserJwt(ada)
      await analytics.track('event')

      uploads().forEach((upload) => {
        expect(upload.body.userJwt).toBe(ada)
      })
    })
  })

  describe('batching delivery', () => {
    beforeEach(() =>
      setup({ strategy: 'batching', config: { size: 50, timeout: 60000 } })
    )

    test('sends the JWT in the userJwt body field of a page-exit upload', async () => {
      analytics.setUserJwt(ada)
      await analytics.track('event')
      window.dispatchEvent(new Event('pagehide'))

      const [upload] = uploads()
      expect(upload.url).toMatch(/\/b$/)
      expect(upload.body.userJwt).toBe(ada)
      expect(upload.body.batch.map((e: any) => e.userJwt)).toEqual([
        undefined,
        undefined,
      ])
    })

    test('keeps each request to one person and their JWT', async () => {
      analytics.setUserJwt(ada)
      await analytics.track('from ada')
      expect(uploads()).toHaveLength(0)

      analytics.setUserJwt(bob)
      await analytics.track('from bob')

      // Bob signing in sent Ada's batch, signed with her JWT.
      expect(uploads()).toHaveLength(1)
      expect(uploads()[0].body.userJwt).toBe(ada)
      expect(uploads()[0].body.batch.map((e: any) => e.userId)).toEqual([
        'ada',
        'ada',
      ])

      window.dispatchEvent(new Event('pagehide'))
      expect(uploads()).toHaveLength(2)
      expect(uploads()[1].body.userJwt).toBe(bob)
      expect(uploads()[1].body.batch.map((e: any) => e.userId)).toEqual([
        'bob',
        'bob',
      ])
    })

    test('a fresh JWT for the same person signs the whole batch', async () => {
      const fresh = jwtFor({ sub: 'cio_0a1b', uid: 'ada' }, 'fresh')
      analytics.setUserJwt(ada)
      await analytics.track('first')
      analytics.setUserJwt(fresh)
      await analytics.track('second')
      window.dispatchEvent(new Event('pagehide'))

      expect(uploads()).toHaveLength(1)
      expect(uploads()[0].body.userJwt).toBe(fresh)
      expect(uploads()[0].body.batch).toHaveLength(3)
    })

    test('sends the events before a withdrawn JWT signed', async () => {
      analytics.setUserJwt(ada)
      await analytics.track('signed')
      analytics.setUserJwt(null)
      await analytics.track('unsigned')
      window.dispatchEvent(new Event('pagehide'))

      const [before, after] = uploads()
      expect(before.body.userJwt).toBe(ada)
      expect(before.body.batch.map((e: any) => e.event)).toEqual([
        undefined,
        'signed',
      ])
      expect(after.body.userJwt).toBeUndefined()
      expect(after.body.batch.map((e: any) => e.event)).toEqual(['unsigned'])
    })

    test('does not split batches for a page that sets no JWT', async () => {
      await analytics.identify('ada')
      await analytics.identify('bob')
      window.dispatchEvent(new Event('pagehide'))

      expect(uploads()).toHaveLength(1)
      expect(uploads()[0].body.batch).toHaveLength(2)
    })
  })

  describe('a JWT the API rejects', () => {
    let rejections: unknown[]

    beforeEach(async () => {
      await setup()
      // Each test's own list, so a late upload of an earlier test can't add.
      const reported: unknown[] = (rejections = [])
      analytics.on('user-jwt-rejected', (rejected) => reported.push(rejected))
    })

    test('reports the reason once and holds the events for the next JWT', async () => {
      jest.mocked(unfetch).mockImplementation(() => rejection('expired'))
      analytics.setUserJwt(ada)
      const ctx = await analytics.track('event')

      // Both the identify and the track were refused: one report, no retry.
      expect(uploads()).toHaveLength(2)
      expect(rejections).toEqual([{ reason: 'expired' }])
      expect(scheduleFlush).not.toHaveBeenCalled()

      const fresh = jwtFor({ sub: 'cio_0a1b', uid: 'ada' }, 'fresh')
      jest.mocked(unfetch).mockImplementation(() => respond(200))
      analytics.setUserJwt(fresh)

      const queue = retryQueue()
      expect(queue.length).toBe(2)
      await cio.identify!(queue.pop()!)
      await cio.track!(queue.pop()!)

      const [, , identify, track] = uploads()
      expect(identify.body.userJwt).toBe(fresh)
      expect(track.body.userJwt).toBe(fresh)
      expect(track.body.messageId).toBe(ctx.event.messageId)
      expect(rejections).toHaveLength(1)
    })

    test('reports a missing JWT for an identified user', async () => {
      jest.mocked(unfetch).mockImplementation(() => rejection('missing'))
      await analytics.identify('ada')

      expect(rejections).toEqual([{ reason: 'missing' }])
      expect(scheduleFlush).not.toHaveBeenCalled()
    })

    test('leaves any other 401 alone', async () => {
      jest
        .mocked(unfetch)
        .mockImplementation(() => respond(401, { error: 'unauthorized' }))
      analytics.setUserJwt(ada)
      await analytics.track('event')

      expect(rejections).toEqual([])
      expect(scheduleFlush).not.toHaveBeenCalled()
    })

    test('gives up on an event after the attempt limit', async () => {
      jest.mocked(unfetch).mockImplementation(() => rejection('expired'))
      analytics.setUserJwt(ada)
      await analytics.track('event')
      const sent = (): number => uploads().length

      jest.useFakeTimers()
      try {
        for (let round = 1; round <= 10; round++) {
          analytics.setUserJwt(
            jwtFor({ sub: 'cio_0a1b', uid: 'ada' }, `${round}`)
          )
          jest.runOnlyPendingTimers()
          const queue = retryQueue()
          while (queue.length) await cio.track!(queue.pop()!)
        }
      } finally {
        jest.useRealTimers()
      }

      // Two events, each sent once and then once per allowed attempt.
      expect(sent()).toBe(2 * (1 + retryQueue().maxAttempts))
    })

    test('setting the rejected JWT again neither reports nor resends', async () => {
      jest.mocked(unfetch).mockImplementation(() => rejection('expired'))
      analytics.setUserJwt(ada)
      await analytics.track('event')
      expect(uploads()).toHaveLength(2)

      analytics.setUserJwt(ada)
      analytics.setUserJwt(ada)
      await analytics.track('another')

      expect(rejections).toEqual([{ reason: 'expired' }])
      expect(scheduleFlush).not.toHaveBeenCalled()
      expect(uploads()).toHaveLength(3)
    })

    test("another user's JWT leaves the first user's held events alone", async () => {
      jest.mocked(unfetch).mockImplementation(() => rejection('expired'))
      analytics.setUserJwt(ada)
      const held = await analytics.track('from ada')

      jest.mocked(unfetch).mockImplementation(() => respond(200))
      analytics.setUserJwt(bob)
      await analytics.track('from bob')
      expect(scheduleFlush).not.toHaveBeenCalled()
      expect(
        uploads()
          .slice(2)
          .map((u) => u.body.userId)
      ).toEqual(['bob', 'bob'])

      // Ada's next JWT sends her two held events, and only hers.
      const fresh = jwtFor({ sub: 'cio_0a1b', uid: 'ada' }, 'fresh')
      analytics.setUserJwt(fresh)
      const queue = retryQueue()
      expect(queue.length).toBe(2)
      await cio.identify!(queue.pop()!)
      await cio.track!(queue.pop()!)

      const resent = uploads().slice(-2)
      expect(resent.map((u) => u.body.userJwt)).toEqual([fresh, fresh])
      expect(resent[1].body.messageId).toBe(held.event.messageId)
      expect(rejections).toHaveLength(1)
    })

    test('reports a missing JWT again after one was set and withdrawn', async () => {
      jest.mocked(unfetch).mockImplementation(() => rejection('missing'))
      await analytics.identify('ada')
      await analytics.track('event')
      expect(rejections).toHaveLength(1)

      analytics.setUserJwt(ada)
      analytics.setUserJwt(null)
      await analytics.track('event')

      expect(rejections).toEqual([{ reason: 'missing' }, { reason: 'missing' }])
    })

    test('holds at most 100 events, dropping the oldest', async () => {
      jest.mocked(unfetch).mockImplementation(() => rejection('expired'))
      analytics.setUserJwt(ada)
      const first = await analytics.track('event 0')
      for (let i = 1; i <= 100; i++) await analytics.track(`event ${i}`)

      jest.mocked(unfetch).mockImplementation(() => respond(200))
      analytics.setUserJwt(jwtFor({ sub: 'cio_0a1b', uid: 'ada' }, 'fresh'))

      const queue = retryQueue()
      expect(queue.length).toBe(100)
      const kept: string[] = []
      while (queue.length) kept.push(queue.pop()!.event.messageId!)
      expect(kept).not.toContain(first.event.messageId)
    })

    test('logs an event it gives up on', async () => {
      jest.mocked(unfetch).mockImplementation(() => rejection('expired'))
      analytics.setUserJwt(ada)
      const ctx = await analytics.track('event')

      jest.useFakeTimers()
      try {
        for (let round = 1; round <= 10; round++) {
          analytics.setUserJwt(
            jwtFor({ sub: 'cio_0a1b', uid: 'ada' }, `${round}`)
          )
          jest.runOnlyPendingTimers()
          const queue = retryQueue()
          while (queue.length) await cio.track!(queue.pop()!)
        }
      } finally {
        jest.useRealTimers()
      }

      expect(ctx.logs().map((l) => l.message)).toContain(
        'Dropped after the last delivery attempt'
      )
    })

    test('keeps the held events, without the JWT, across a page exit', async () => {
      await setup(undefined, true)
      jest.mocked(unfetch).mockImplementation(() => rejection('expired'))
      analytics.setUserJwt(ada)
      const ctx = await analytics.track('event')

      window.dispatchEvent(new PageTransitionEvent('pagehide'))

      const stored = JSON.stringify(Object.entries(localStorage))
      expect(stored).toContain(ctx.event.messageId)
      expect(stored).not.toContain(ada)
      expect(stored).not.toContain('userJwt')
    })
  })
})
