---
'@customerio/cdp-analytics-browser': patch
---

Load destination scripts on `cdp-eu.customer.io` from the SDK's CDN host, as the SDK already did for `cdp.customer.io`. An EU site behind a proxy that `cdnURL` or the snippet's `_cdn` points at now loads its direct destinations, and the browser plugins of the Amplitude and Braze cloud destinations, through the proxy.
