---
'@customerio/cdp-analytics-browser': minor
---

`analytics.setUserJwt(jwt)` now signs the person in and signs their Data Pipelines uploads, for workspaces that require signed user tokens.

- It identifies the person the JWT names (its `uid`, or else its `cio_` subject), as `identify()` would. While they are signed in, `identify()` only updates that person's traits, and a call that names anyone else is ignored with a console warning. A JWT that names no one is ignored.
- Each upload carries its user's JWT: in the `X-CIO-User-JWT` header, or in the `userJwt` body field of a keepalive upload such as the one sent as the page closes. With `batching`, a batch holds one person's events.
- When the Pipelines API rejects a JWT, `analytics.on('user-jwt-rejected', ({ reason }) => ...)` fires once for that JWT, and so does the in-app plugin's `in-app:user-jwt-rejected`. The refused events wait for the next `setUserJwt` and are sent again with it, up to the retry queue's attempt limit. With `batching`, the API does not report a rejection.

The JWT is kept in memory only and is never stored with queued events.
