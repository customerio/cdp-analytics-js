---
'@customerio/cdp-analytics-node': patch
---

Measure an event's size in bytes when it is queued. The check missed most characters, so events over the API's 32 KB limit were sent, dropped by the API and reported as delivered. They are now refused before sending: the call's callback gets `Error: Event exceeds maximum event size of 32 KB`, and the `error` event fires with the code `delivery_failure`. A change made to an event after it is queued isn't measured. `closeAndFlush` now sends queued events right away instead of waiting for events that are still in plugins, in flight or running their callback.
