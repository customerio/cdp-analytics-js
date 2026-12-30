import { Analytics } from '../../../core/analytics'
import { createInboxAPI, GistInboxMessage } from '../inbox_messages'

function makeMessage(
  overrides: Partial<GistInboxMessage> = {}
): GistInboxMessage {
  return {
    messageType: 'inline',
    expiry: '',
    priority: 0,
    type: 'test',
    properties: {},
    queueId: `msg-${Math.random().toString(36).slice(2)}`,
    userToken: 'user-1',
    deliveryId: 'delivery-1',
    sentAt: new Date().toISOString(),
    opened: false,
    ...overrides,
  }
}

function createMockGist(messages: GistInboxMessage[]) {
  const listeners: Record<string, Function[]> = {}
  return {
    getInboxMessages: jest.fn().mockResolvedValue(messages),
    updateInboxMessageOpenState: jest.fn(),
    removeInboxMessage: jest.fn(),
    events: {
      on: jest.fn((event: string, cb: Function) => {
        if (!listeners[event]) listeners[event] = []
        listeners[event].push(cb)
      }),
      off: jest.fn((event: string, cb: Function) => {
        listeners[event] = (listeners[event] || []).filter((l) => l !== cb)
      }),
      emit: (event: string, data: any) => {
        ;(listeners[event] || []).forEach((cb) => cb(data))
      },
    },
  }
}

describe('Inbox _cio topic filtering', () => {
  const analytics = { track: jest.fn() } as unknown as Analytics

  const regularMessage = makeMessage({
    queueId: 'regular',
    topics: ['news'],
  })
  const noTopicMessage = makeMessage({
    queueId: 'no-topic',
    topics: [],
  })
  const cioMessage = makeMessage({
    queueId: 'cio-msg',
    topics: ['_cio_inbox_5'],
  })
  const mixedMessage = makeMessage({
    queueId: 'mixed-msg',
    topics: ['news', '_cio_feed'],
  })

  const allMessages = [regularMessage, noTopicMessage, cioMessage, mixedMessage]

  describe('no topics specified', () => {
    it('should return messages without _cio topics', async () => {
      const gist = createMockGist(allMessages)
      const inbox = createInboxAPI(analytics, gist, [])

      const messages = await inbox.messages()
      const ids = messages.map((m) => m.messageId)

      expect(ids).toContain('regular')
      expect(ids).toContain('no-topic')
      expect(ids).not.toContain('cio-msg')
      expect(ids).not.toContain('mixed-msg')
    })

    it('should not count _cio messages in total', async () => {
      const gist = createMockGist(allMessages)
      const inbox = createInboxAPI(analytics, gist, [])

      expect(await inbox.total()).toBe(2)
    })

    it('should not count _cio messages in totalUnopened', async () => {
      const gist = createMockGist(allMessages)
      const inbox = createInboxAPI(analytics, gist, [])

      expect(await inbox.totalUnopened()).toBe(2)
    })

    it('should filter _cio messages in onUpdates', async () => {
      const gist = createMockGist(allMessages)
      const inbox = createInboxAPI(analytics, gist, [])

      const result = await new Promise<any[]>((resolve) => {
        inbox.onUpdates((messages) => resolve(messages))
        gist.events.emit('messageInboxUpdated', allMessages)
      })

      const ids = result.map((m) => m.messageId)
      expect(ids).toContain('regular')
      expect(ids).toContain('no-topic')
      expect(ids).not.toContain('cio-msg')
      expect(ids).not.toContain('mixed-msg')
    })
  })

  describe('non-_cio topic specified', () => {
    it('should return matching messages but exclude _cio messages', async () => {
      const gist = createMockGist(allMessages)
      const inbox = createInboxAPI(analytics, gist, ['news'])

      const messages = await inbox.messages()
      const ids = messages.map((m) => m.messageId)

      expect(ids).toContain('regular')
      expect(ids).not.toContain('no-topic')
      expect(ids).not.toContain('cio-msg')
      // mixed-msg has 'news' but also has '_cio_feed', should be excluded
      expect(ids).not.toContain('mixed-msg')
    })

    it('should not count _cio messages in total', async () => {
      const gist = createMockGist(allMessages)
      const inbox = createInboxAPI(analytics, gist, ['news'])

      expect(await inbox.total()).toBe(1)
    })
  })

  describe('_cio topic explicitly specified', () => {
    it('should return _cio messages when explicitly requested', async () => {
      const gist = createMockGist(allMessages)
      const inbox = createInboxAPI(analytics, gist, ['_cio_inbox_5'])

      const messages = await inbox.messages()
      const ids = messages.map((m) => m.messageId)

      expect(ids).toContain('cio-msg')
      expect(ids).not.toContain('mixed-msg')
      expect(ids).not.toContain('regular')
      expect(ids).not.toContain('no-topic')
    })

    it('should return _cio messages when a _cio topic is requested alongside others', async () => {
      const gist = createMockGist(allMessages)
      const inbox = createInboxAPI(analytics, gist, ['news', '_cio_feed'])

      const messages = await inbox.messages()
      const ids = messages.map((m) => m.messageId)

      expect(ids).toContain('regular')
      expect(ids).toContain('mixed-msg')
      expect(ids).not.toContain('no-topic')
      expect(ids).not.toContain('cio-msg')
    })
  })
})

describe('onUnopenedCountUpdates', () => {
  const analytics = { track: jest.fn() } as unknown as Analytics

  const news = (queueId: string, opened = false) =>
    makeMessage({ queueId, topics: ['news'], opened })

  it("calls back with the unopened count of this inbox's messages", () => {
    const gist = createMockGist([])
    const inbox = createInboxAPI(analytics, gist, ['news'])
    const counts: number[] = []
    inbox.onUnopenedCountUpdates((count) => counts.push(count))

    gist.events.emit('messageInboxUpdated', [
      news('a'),
      news('b'),
      news('c', true),
      makeMessage({ queueId: 'other-topic', topics: ['alerts'] }),
      makeMessage({ queueId: 'cio', topics: ['news', '_cio_feed'] }),
    ])

    expect(counts).toEqual([2])
  })

  it('calls back only when the count changes', () => {
    const gist = createMockGist([])
    const inbox = createInboxAPI(analytics, gist, ['news'])
    const counts: number[] = []
    inbox.onUnopenedCountUpdates((count) => counts.push(count))

    gist.events.emit('messageInboxUpdated', [news('a'), news('b')])
    gist.events.emit('messageInboxUpdated', [news('a'), news('b')])
    gist.events.emit('messageInboxUpdated', [news('a'), news('b', true)])

    expect(counts).toEqual([2, 1])
  })

  it('calls back with 0 when the inbox empties, as it does on reset', () => {
    const gist = createMockGist([])
    const inbox = createInboxAPI(analytics, gist, ['news'])
    const counts: number[] = []
    inbox.onUnopenedCountUpdates((count) => counts.push(count))

    gist.events.emit('messageInboxUpdated', [news('a')])
    gist.events.emit('messageInboxUpdated', [])

    expect(counts).toEqual([1, 0])
  })

  it('never calls back after unsubscribing', () => {
    const gist = createMockGist([])
    const inbox = createInboxAPI(analytics, gist, ['news'])
    const callback = jest.fn()
    const unsubscribe = inbox.onUnopenedCountUpdates(callback)

    unsubscribe()
    gist.events.emit('messageInboxUpdated', [news('a')])

    expect(callback).not.toHaveBeenCalled()
  })

  it('never calls back once unsubscribed during the same update', () => {
    const gist = createMockGist([])
    const inbox = createInboxAPI(analytics, gist, ['news'])
    const second = jest.fn()
    let unsubscribeSecond = () => {}
    inbox.onUnopenedCountUpdates(() => unsubscribeSecond())
    unsubscribeSecond = inbox.onUnopenedCountUpdates(second)

    gist.events.emit('messageInboxUpdated', [news('a')])

    expect(second).not.toHaveBeenCalled()
  })
})

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  expect(condition()).toBe(true)
}

describe('markAllOpened', () => {
  const analytics = { track: jest.fn() } as unknown as Analytics

  // A gist-web stand-in whose cached inbox changes as messages are marked.
  function createMarkingGist(initial: GistInboxMessage[]) {
    const gist = createMockGist([])
    let current = initial
    gist.getInboxMessages.mockImplementation(async () => current)
    const marked: string[] = []
    let inFlight = 0
    let overlapped = false
    gist.updateInboxMessageOpenState.mockImplementation(
      async (queueId: string, opened: boolean) => {
        inFlight += 1
        overlapped = overlapped || inFlight > 1
        await Promise.resolve()
        inFlight -= 1
        marked.push(queueId)
        current = current.map((m) =>
          m.queueId === queueId ? { ...m, opened } : m
        )
      }
    )
    return {
      gist,
      marked,
      overlapped: () => overlapped,
      setCurrent: (messages: GistInboxMessage[]) => {
        current = messages
      },
    }
  }

  it("marks each unopened message of this inbox's topics opened, one at a time", async () => {
    const { gist, marked, overlapped } = createMarkingGist([
      makeMessage({ queueId: 'a', topics: ['news'] }),
      makeMessage({ queueId: 'b', topics: ['news'] }),
      makeMessage({ queueId: 'already', topics: ['news'], opened: true }),
      makeMessage({ queueId: 'other-topic', topics: ['alerts'] }),
      makeMessage({ queueId: 'cio', topics: ['news', '_cio_feed'] }),
    ])
    const inbox = createInboxAPI(analytics, gist, ['news'])

    await inbox.markAllOpened()

    expect(marked.sort()).toEqual(['a', 'b'])
    expect(gist.updateInboxMessageOpenState).toHaveBeenCalledWith('a', true)
    expect(overlapped()).toBe(false)
    expect(await inbox.totalUnopened()).toBe(0)
  })

  it('keeps marking after a failure, then rejects', async () => {
    const { gist, marked } = createMarkingGist([
      makeMessage({
        queueId: 'a',
        topics: ['news'],
        sentAt: '2026-01-03T00:00:00Z',
      }),
      makeMessage({
        queueId: 'fails',
        topics: ['news'],
        sentAt: '2026-01-02T00:00:00Z',
      }),
      makeMessage({
        queueId: 'c',
        topics: ['news'],
        sentAt: '2026-01-01T00:00:00Z',
      }),
    ])
    const succeed = gist.updateInboxMessageOpenState.getMockImplementation()!
    gist.updateInboxMessageOpenState.mockImplementation(
      async (queueId: string, opened: boolean) => {
        if (queueId === 'fails')
          throw new Error('Failed to mark inbox message opened: 500')
        return succeed(queueId, opened)
      }
    )
    const inbox = createInboxAPI(analytics, gist, ['news'])

    await expect(inbox.markAllOpened()).rejects.toThrow()

    expect(marked).toEqual(['a', 'c'])
    expect(await inbox.totalUnopened()).toBe(1)
  })

  it('stops when the profile changes partway through', async () => {
    const { gist, marked, setCurrent } = createMarkingGist([
      makeMessage({
        queueId: 'a1',
        topics: ['news'],
        sentAt: '2026-01-02T00:00:00Z',
      }),
      makeMessage({
        queueId: 'a2',
        topics: ['news'],
        sentAt: '2026-01-01T00:00:00Z',
      }),
    ])
    const succeed = gist.updateInboxMessageOpenState.getMockImplementation()!
    gist.updateInboxMessageOpenState.mockImplementation(
      async (queueId: string, opened: boolean) => {
        await succeed(queueId, opened)
        // Another profile signs in while the first message is being marked.
        setCurrent([makeMessage({ queueId: 'b1', topics: ['news'] })])
      }
    )
    const inbox = createInboxAPI(analytics, gist, ['news'])

    await inbox.markAllOpened()

    expect(marked).toEqual(['a1'])
    expect(await inbox.totalUnopened()).toBe(1)
  })

  it('leaves alone messages that arrive or get opened elsewhere while it runs', async () => {
    const { gist, marked, setCurrent } = createMarkingGist([
      makeMessage({
        queueId: 'a',
        topics: ['news'],
        sentAt: '2026-01-02T00:00:00Z',
      }),
      makeMessage({
        queueId: 'b',
        topics: ['news'],
        sentAt: '2026-01-01T00:00:00Z',
      }),
    ])
    const succeed = gist.updateInboxMessageOpenState.getMockImplementation()!
    gist.updateInboxMessageOpenState.mockImplementation(
      async (queueId: string, opened: boolean) => {
        await succeed(queueId, opened)
        setCurrent([
          makeMessage({ queueId: 'a', topics: ['news'], opened: true }),
          makeMessage({ queueId: 'b', topics: ['news'], opened: true }),
          makeMessage({ queueId: 'new', topics: ['news'] }),
        ])
      }
    )
    const inbox = createInboxAPI(analytics, gist, ['news'])

    await inbox.markAllOpened()

    expect(marked).toEqual(['a'])
  })

  it('stops both overlapping calls when the profile changes, each with its own outcome', async () => {
    const { gist, setCurrent } = createMarkingGist([
      makeMessage({
        queueId: 'a1',
        topics: ['news'],
        sentAt: '2026-01-02T00:00:00Z',
      }),
      makeMessage({
        queueId: 'a2',
        topics: ['news'],
        sentAt: '2026-01-01T00:00:00Z',
      }),
    ])
    const requests: string[] = []
    const answers: Array<(ok: boolean) => void> = []
    gist.updateInboxMessageOpenState.mockImplementation(
      (queueId: string) =>
        new Promise<void>((resolve, reject) => {
          requests.push(queueId)
          answers.push((ok) =>
            ok ? resolve() : reject(new Error('Failed: 500'))
          )
        })
    )
    const inbox = createInboxAPI(analytics, gist, ['news'])

    const first = inbox.markAllOpened()
    const second = inbox.markAllOpened()
    await waitFor(() => requests.length === 2)
    // Another profile signs in while both requests are out.
    setCurrent([makeMessage({ queueId: 'b1', topics: ['news'] })])
    answers[0](false)
    answers[1](true)

    await expect(first).rejects.toThrow('Failed: 500')
    await expect(second).resolves.toBeUndefined()
    expect(requests).toEqual(['a1', 'a1'])
  })
})
