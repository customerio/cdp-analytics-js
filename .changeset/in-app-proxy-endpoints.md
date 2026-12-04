---
'@customerio/cdp-analytics-browser': minor
---

Add an `endpoints` setting to the In-App plugin, for sites that send in-app traffic through a reverse proxy. In `analytics.load`, set `integrations['Customer.io In-App Plugin'].endpoints` to the proxy's URLs for `queue`, `realtime` and `renderer`. Give each as a full URL with its scheme, such as `https://cio.example.com/consumer`. A URL left out keeps Customer.io's host. Give `renderer` with no version, because the SDK adds the one it was built for. Put the proxy on a subdomain of its own, such as `cio.example.com`, because message frames have no sandbox, and have it rewrite the renderer's redirect onto its own host so message frames stay on it. Messages built in the legacy in-app editor still load from Customer.io directly. Fonts and images a message links keep loading from their own hosts. The SDK now uses gist-web 3.30.0.
