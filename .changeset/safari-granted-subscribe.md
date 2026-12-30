---
'@customerio/cdp-analytics-browser': patch
---

Web push `subscribe()` no longer calls `Notification.requestPermission()` when permission is already granted. Safari resolves that call to `denied` outside a user gesture, even after the person allowed notifications, so calling `subscribe()` on page load for returning Safari visitors threw "Notification permission was not granted." and never registered their device.
