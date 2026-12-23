import type { Analytics } from '.'

/**
 * The user JWT a page handed over before the in-app plugin loaded, per
 * Analytics instance. The in-app plugin takes it and gives it to gist-web
 * before gist-web's first request. It's a credential, so it's kept here rather
 * than on the instance, where it would be part of the published types and of
 * `window.cioanalytics`. A stored null means the page withdrew its JWT.
 */
export const pendingUserJwts = new WeakMap<object, string | null>()

/**
 * Per Analytics instance while it loads: brings `pendingUserJwts` up to date
 * with the setUserJwt() and reset() calls the page made after the pre-load
 * flush, while plugins were still loading. The in-app plugin runs it right
 * before it starts gist-web.
 */
export const pendingUserJwtCatchUps = new WeakMap<object, () => void>()

/** Emitted with the user's id when the page hands over that user's JWT. */
export const userJwtEvent = 'user-jwt'
/** Emitted with `{ reason }` when the Pipelines API rejects a JWT. */
export const userJwtRejectedEvent = 'user-jwt-rejected'

type SignedIn = { user?: string; jwts: Map<string, string> }

// Per Analytics instance, in memory only: the user the page's JWT signed in,
// and each user's latest JWT, kept so their queued events still upload signed.
const signedIn = new WeakMap<object, SignedIn>()

/** The user a JWT names: its `uid`, or else its `cio_` subject. */
export function userJwtUser(jwt: string): string | undefined {
  try {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(part), (c) => c.charCodeAt(0))
    const { uid, sub } = JSON.parse(new TextDecoder().decode(bytes))
    if (typeof sub != 'string' || !/^cio_[0-9a-f]+$/.test(sub)) return
    return typeof uid == 'string' && uid ? uid : sub
  } catch {
    return undefined
  }
}

/** The user `setUserJwt` signed in, until `reset()` or `setUserJwt(null)`. */
export const signedInUser = (analytics: object): string | undefined =>
  signedIn.get(analytics)?.user

/** The JWT to send with a user's events, if the page handed one over. */
export const userJwtFor = (
  analytics: object,
  user?: string | null
): string | undefined =>
  user ? signedIn.get(analytics)?.jwts.get(user) : undefined

export function signOut(analytics: object): void {
  const state = signedIn.get(analytics)
  if (state) state.user = undefined
}

/**
 * Makes the JWT's user the identified user, as identify() would, and keeps
 * the JWT for that user's uploads. A JWT that names no user is ignored.
 */
export function signIn(analytics: Analytics, jwt: string | null): void {
  const state: SignedIn = signedIn.get(analytics) ?? { jwts: new Map() }
  signedIn.set(analytics, state)
  if (!jwt) {
    if (state.user) state.jwts.delete(state.user)
    state.user = undefined
    return
  }
  const user = userJwtUser(jwt)
  if (!user) return
  state.jwts.set(user, jwt)
  state.user = user
  analytics.emit(userJwtEvent, user)
  const identify = (): void => {
    const current = state.user
    if (current && analytics.user().id() !== current) {
      analytics.identify(current).catch(console.error)
    }
  }
  if (analytics.initialized) identify()
  else analytics.once('initialize', identify)
}
