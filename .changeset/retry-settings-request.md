---
'@customerio/cdp-analytics-browser': patch
---

Retry the settings request up to two more times when it gets a 5xx, 408 or 429, instead of losing every event on the page
