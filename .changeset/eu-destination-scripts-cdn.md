---
'@customerio/cdp-analytics-browser': patch
---

Load destination scripts on `cdp-eu.customer.io` through a proxy, as the SDK already did for `cdp.customer.io`. An EU site whose CDN host is a proxy, set with `cdnURL` or by loading the snippet from the proxy, now loads its destinations in web mode, and the browser plugins of the Amplitude and Braze destinations in cloud mode, through that proxy. The proxy needs to forward `/v1/analytics-js/actions/` to `cdp-eu.customer.io`, as US proxies already do for `cdp.customer.io`. Sites without a proxy load these scripts from the same URLs as before.
