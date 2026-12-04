---
'@customerio/cdp-analytics-browser': minor
---

Add an `endpoints` setting to the In-App plugin, for sites that send in-app traffic through a reverse proxy on their own domain. Set `queue`, `realtime` and `renderer` to the proxy's routes under `integrations['Customer.io In-App Plugin']` in `analytics.load`, where `integrations['Customer.io Data Pipelines'].apiHost` already proxies Data Pipelines. Each URL left out keeps Customer.io's host. Give `renderer` with no version, because the SDK adds the one it was built for, and have the proxy rewrite the renderer's redirect onto its own host so message frames stay on it. Messages built in the legacy in-app editor still load from Customer.io directly. The SDK now uses gist-web 3.30.0.
