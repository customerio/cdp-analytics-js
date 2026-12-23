import { Analytics } from '../../core/analytics'
import { JourneysEvents } from './events'

const CIO_TOPIC_PREFIX = '_cio'

export interface GistInboxMessage {
  messageType: string
  expiry: string
  priority: number
  topics?: string[]
  type: string
  properties: { [key: string]: any }
  queueId: string
  userToken: string
  deliveryId: string
  sentAt: string
  opened: boolean
}

export type InboxActionBehavior =
  | 'openUrl'
  | 'dismiss'
  | 'openDeeplink'
  | 'performAction'

export interface InboxActionConfig {
  behavior: InboxActionBehavior
  action?: string
  name?: string
  dismiss?: boolean
  newTab?: boolean
}

export interface InboxMessageActionParams {
  message: GistInboxMessage
  action: 'opened' | 'dismissed' | 'clicked' | 'unopened'
  actionConfig?: InboxActionConfig
}

export interface InboxMessage {
  // Unique identifier for this messeage
  readonly messageId: string

  // If the message has been marked opened
  readonly opened: boolean

  // The properties payload of the message
  readonly properties: { [key: string]: any }

  // When the message was sent
  readonly sentAt: Date

  // When the message expires
  readonly expiresAt?: Date

  // Optional message type
  readonly type: string

  // Optional list of topics this message belongs to
  readonly topics: string[]

  /**
   * Tracks a click metric for the message with an optional tracked response value.
   * @returns void
   */
  trackClick(trackedResponse?: string): void

  /**
   * Marks this message as opened
   * @returns Promise that resolves when the message is marked as opened
   */
  markOpened(): Promise<void>

  /**
   * Marks this message as unopened
   * @returns Promise that resolves when the message is marked as unopened
   */
  markUnopened(): Promise<void>

  /**
   * Marks this message as deleted
   * @returns Promise that resolves when the message is deleted
   */
  markDeleted(): Promise<void>
}

export interface InboxAPI {
  /**
   * Returns the total number of messages
   * @returns Promise that resolves to the total count of messages
   */
  total(): Promise<number>

  /**
   * Returns the count of unopened messages
   * @returns Promise that resolves to the count of unopened messages
   */
  totalUnopened(): Promise<number>

  /**
   * Returns all inbox messages
   * @returns Promise that resolves to an array of inbox messages
   */
  messages(): Promise<InboxMessage[]>

  /**
   * Subscribe to inbox message updates
   * @param callback - Function called with array of InboxMessage objects when the message list changes.
   * @returns Unsubscribe function to remove the listener
   */
  onUpdates(callback: (messages: InboxMessage[]) => void): () => void

  /**
   * Subscribe to changes in the count of unopened messages, counted the way
   * totalUnopened() counts them. Called only when the count changes, including
   * with 0 when the user resets. Use totalUnopened() for the current count.
   * @param callback - Function called with the new unopened count.
   * @returns Unsubscribe function to remove the listener
   */
  onUnopenedCountUpdates(callback: (count: number) => void): () => void

  /**
   * Marks every message that is unopened right now as opened, one at a time,
   * tracking each open as markOpened() does. Messages that arrive meanwhile are
   * left alone, and it stops if the user changes.
   * @returns Promise that resolves once every message is marked, or rejects if
   * any of them could not be (the others stay marked)
   */
  markAllOpened(): Promise<void>
}

function createInboxMessage(
  analyticsInstance: Analytics,
  gist: any,
  gistMessage: GistInboxMessage
): InboxMessage {
  return {
    sentAt: new Date(gistMessage.sentAt),
    expiresAt: gistMessage.expiry ? new Date(gistMessage.expiry) : undefined,
    messageId: gistMessage.queueId,
    opened: gistMessage?.opened === true,
    properties: gistMessage.properties,
    type: gistMessage.type || '',
    topics: gistMessage.topics || [],
    trackClick: (trackedResponse?: string) => {
      if (
        typeof gistMessage.deliveryId === 'undefined' ||
        gistMessage.deliveryId === ''
      ) {
        return
      }
      void analyticsInstance.track(JourneysEvents.Metric, {
        deliveryId: gistMessage.deliveryId,
        metric: JourneysEvents.Clicked,
        actionName: trackedResponse,
      })
    },
    markOpened: async () => {
      await gist.updateInboxMessageOpenState(gistMessage.queueId, true)
    },
    markUnopened: async () => {
      await gist.updateInboxMessageOpenState(gistMessage.queueId, false)
    },
    markDeleted: async () => {
      await gist.removeInboxMessage(gistMessage.queueId)
    },
  }
}

async function getFilteredMessages(
  gist: any,
  topics: string[],
  messages: GistInboxMessage[] | null
): Promise<GistInboxMessage[]> {
  let allMessages = messages
  if (!allMessages || !Array.isArray(allMessages)) {
    allMessages = (await gist.getInboxMessages()) as GistInboxMessage[]
  }
  return filterMessages(topics, allMessages)
}

function filterMessages(
  topics: string[],
  messages: GistInboxMessage[] | null
): GistInboxMessage[] {
  if (!messages || !Array.isArray(messages)) {
    return []
  }

  const allMessages = messages.slice().sort((a, b) => {
    return new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime()
  })

  if (topics.length === 0) {
    return allMessages.filter((message) => {
      const messageTopics = message.topics
      if (!messageTopics || messageTopics.length === 0) {
        return true
      }
      return !messageTopics.some((topic) => topic.startsWith(CIO_TOPIC_PREFIX))
    })
  }

  const hasCioTopic = topics.some((topic) => topic.startsWith(CIO_TOPIC_PREFIX))

  return allMessages.filter((message) => {
    const messageTopics = message.topics
    if (!messageTopics || messageTopics.length === 0) {
      return false
    }
    if (
      !hasCioTopic &&
      messageTopics.some((topic) => topic.startsWith(CIO_TOPIC_PREFIX))
    ) {
      return false
    }
    return messageTopics.some((messageTopic) => topics.includes(messageTopic))
  })
}

async function markUnopenedOpened(gist: any, topics: string[]): Promise<void> {
  const unopened = (await getFilteredMessages(gist, topics, null)).filter(
    (message) => message?.opened !== true
  )
  const failures: unknown[] = []
  for (const message of unopened) {
    // Re-read gist-web's cache for the current user before each one: a
    // message missing from it belongs to a user who has since changed (so
    // the rest are skipped too), or was opened or removed elsewhere.
    const current = (await gist.getInboxMessages()) as GistInboxMessage[] | null
    const stillUnopened = current?.some(
      (m) => m.queueId === message.queueId && m.opened !== true
    )
    if (!stillUnopened) continue

    try {
      await gist.updateInboxMessageOpenState(message.queueId, true)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Failed to mark ${failures.length} of ${
        unopened.length
      } inbox messages opened: ${String(failures[0])}`
    )
  }
}

function countUnopened(messages: GistInboxMessage[]): number {
  return messages.filter((message) => message?.opened !== true).length
}

export function createInboxAPI(
  analyticsInstance: Analytics,
  gist: any,
  topics: string[]
): InboxAPI {
  return {
    total: async () => {
      const messages = await getFilteredMessages(gist, topics, null)
      return messages.length
    },
    totalUnopened: async () => {
      const messages = await getFilteredMessages(gist, topics, null)
      return countUnopened(messages)
    },
    messages: async (): Promise<InboxMessage[]> => {
      const messages = await getFilteredMessages(gist, topics, null)
      return messages.map((msg) =>
        createInboxMessage(analyticsInstance, gist, msg)
      )
    },
    onUpdates: (callback: (messages: InboxMessage[]) => void): (() => void) => {
      const handler = async (gistMessages: GistInboxMessage[]) => {
        try {
          const filteredMessages = await getFilteredMessages(
            gist,
            topics,
            gistMessages
          )
          const inboxMessages = filteredMessages.map((msg) =>
            createInboxMessage(analyticsInstance, gist, msg)
          )

          callback(inboxMessages)
        } catch (error) {
          console.error('Error processing inbox updates:', error)
        }
      }

      gist.events.on('messageInboxUpdated', handler)

      // Return unsubscribe function
      return () => {
        gist.events.off('messageInboxUpdated', handler)
      }
    },
    onUnopenedCountUpdates: (
      callback: (count: number) => void
    ): (() => void) => {
      let subscribed = true
      let lastCount: number | undefined
      const handler = (gistMessages: GistInboxMessage[]) => {
        // gist-web still calls a listener removed during the same dispatch.
        if (!subscribed) return
        try {
          const count = countUnopened(filterMessages(topics, gistMessages))
          if (count === lastCount) return
          lastCount = count
          callback(count)
        } catch (error) {
          console.error('Error processing inbox updates:', error)
        }
      }

      gist.events.on('messageInboxUpdated', handler)

      return () => {
        subscribed = false
        gist.events.off('messageInboxUpdated', handler)
      }
    },
    markAllOpened: (): Promise<void> => markUnopenedOpened(gist, topics),
  }
}
