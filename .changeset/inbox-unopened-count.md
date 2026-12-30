---
'@customerio/cdp-analytics-browser': minor
---

Add `onUnopenedCountUpdates(callback)` and `markAllOpened()` to the In-App plugin's inbox API, so a site can drive an unread badge. `onUnopenedCountUpdates` calls back with the unopened count, counted the way `totalUnopened()` counts it, whenever that count changes, and with 0 when the user resets. It returns a function that unsubscribes. `markAllOpened()` marks the messages that are unopened when it's called as opened, one at a time, and each counts as an open as `markOpened()` does. It rejects if any could not be marked (the rest stay marked), and stops if the user changes.
