---
'@customerio/cdp-analytics-browser': minor
---

`analytics.setUserJwt(jwt)` now signs the person in and signs their Data Pipelines uploads, for workspaces that require signed user tokens.

- It identifies the person the JWT names (its `uid`, or else its `cio_` subject), as `identify()` would. While they are signed in, `identify()` only updates that person's traits: a call that names anyone else is ignored with a console warning, and its callback still runs. A JWT that names no one is ignored.
- Each upload carries its user's JWT in the `userJwt` body field, next to the write key, so uploads stay simple CORS requests with no extra headers. With `batching`, a batch holds one person's events, and a withdrawn JWT ends the batch it signed.
- When the Pipelines API rejects a JWT, `analytics.on('user-jwt-rejected', ({ reason }) => ...)` fires once for that JWT, and the in-app plugin's `in-app:user-jwt-rejected` listener hears it too, once per JWT across both. Up to 100 refused events wait for that person's next JWT and are sent again with it, up to the retry queue's attempt limit. With `batching`, the API does not report a rejection.

The JWT is kept in memory only and is never stored with queued events. A person's last JWT stays in memory after `reset()`, to sign the events they had already queued.
