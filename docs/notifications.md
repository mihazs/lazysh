# Agent inbox and local notifications

Open **Inbox** and enable **Monitor connected hosts** after installing the host companion's lifecycle hooks. Monitoring reads normalized status snapshots over existing, host-key-verified SSH connections. It does not open a listener or upload transcripts. The first snapshot establishes a baseline without producing a burst of old alerts.

**Enable system notifications** explicitly checks or requests the OS notification permission. **Test notification** submits a local test. New `needs_attention` events produce one alert containing the agent name and project directory. When the host's event journal says what happened (a question, an approval, a plan or menu choice, a failed turn, a host restart or a lost multiplexer), the alert says it too. Permission denial leaves the inbox usable. **Pause system notifications** stops alerts while collection continues; uncheck monitoring to stop collection too.

The notification inbox opens on **Agent inbox**. Select **Usage** to see the current connected session’s [AI account usage](ai-account-usage.md), background collection and recorded token panels where available, even when the terminal status usage item is hidden. Switching back preserves the inbox filters. Closing the page returns to the original workspace; with no connected session, Usage explains that it is unavailable.

The [inbox reference](reference/inbox.md) describes polling, retention and deduplication limits. To remove deduplication history and notification preferences too, clear the application data.

While monitoring is on, an agent that becomes blocked or done in a [Herdr](multiplexers.md#live-updates-and-the-inbox) pane is also an inbox event, from Herdr's own live stream, whichever page or terminal is shown; the same turn reported by a hook is one row and one alert.

Select an inbox row or supported notification action to return to its still-connected SSH session, then inspect or answer the agent through its session controls. See the [inbox reference](reference/inbox.md) for action and platform limits.

## Background push remains separate

Local monitoring requires the app to be running and able to poll. For the boundary between local notifications and background delivery, see [notification delivery](explanation/notification-delivery.md).
