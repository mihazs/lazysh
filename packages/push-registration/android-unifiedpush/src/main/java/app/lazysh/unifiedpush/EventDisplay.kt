package app.lazysh.unifiedpush

import java.util.UUID

/** The host's own events, which only the bound host route publishes. */
private val HOST_KINDS=setOf("host_restarted","multiplexer_failed")
/** The kinds whose tap can be resolved to its owner: a `working` one opens the app only. */
internal val TARGET_KINDS=setOf("needs_attention","done")+HOST_KINDS

internal class DisplayEvent(val deviceId:String, val generation:Long, val receiptId:String,
    val eventId:String, val kind:String, val issuedAt:Long, val expiresAt:Long,
    val accountId:String?=null, val sourceId:String?=null) {
    override fun toString() = "BoundDisplayEvent"
}

internal fun parseDisplayEvent(content:ByteArray, decrypted:Boolean):DisplayEvent? = try {
    if (!decrypted) null else {
        val base=setOf("schemaVersion","deviceId","generation","receiptId","eventId","kind","alias","issuedAt","expiresAt")
        val pair=setOf("accountId","sourceId")
        val identified=try { EnrollmentFields.parse(content,2048,base+pair) } catch (_:Exception) { null }
        val fields=identified ?: EnrollmentFields.parse(content,2048,base)
        val version=fields.number("schemaVersion")
        require((identified==null && version==2L) || (identified!=null && version==3L))
        val account=identified?.string("accountId")
        val source=identified?.string("sourceId")
        if (identified!=null) require(canonicalUuid(checkNotNull(account)) && canonicalUuid(checkNotNull(source)))
        val device=fields.string("deviceId")
        val receipt=fields.string("receiptId")
        val event=fields.string("eventId")
        val kind=fields.string("kind")
        val alias=fields.string("alias")
        val issued=fields.number("issuedAt")
        val expires=fields.number("expiresAt")
        require(canonicalUuid(device) && canonicalUuid(receipt) &&
            (if(identified==null) UUID.fromString(event).toString()==event else canonicalUuid(event)) && (kind=="working" || kind in TARGET_KINDS) &&
            alias.length in 1..64 && alias.all { it in ' '..'~' } && expires>issued && expires-issued<=300)
        DisplayEvent(device,fields.number("generation"),receipt,event,kind,issued,expires,account,source)
    }
} catch (_:Exception) { null }

/** No credentials, endpoint or prompt contents enter this separate private state. */
internal data class DisplayBinding(val localId:String, val epoch:Long, val instance:String,
    val deviceId:String, val generation:Long, val subscriptionId:String)
internal data class DisplayTarget(val eventId:String,val accountId:String,val sourceId:String,val kind:String)
internal data class DisplayReceipt(val receiptId:String, val expiresAt:Long,val target:DisplayTarget?=null)
internal data class DisplayState(val binding:DisplayBinding, val enabled:Boolean,
    val highWater:Long, val receipts:List<DisplayReceipt>)
internal interface DisplayStore { var value:DisplayState? }
internal interface DisplayNotifications {
    fun permitted():Boolean
    fun post(kind:String,receiptId:String)
    fun cancel()
}

/** Callers hold registration -> enrollment before entering this monitor. The
 * durable admission precedes notify: process death can lose a notification, never
 * justify retrying a receipt whose side effect may already have happened. */
internal class EventDisplayController(private val store:DisplayStore,
    private val notifications:DisplayNotifications, private val now:()->Long) {
    private var failed=false
    private fun <T> storage(action:()->T):T {
        check(!failed) { "Private notification state unavailable" }
        return try { action() } catch (_:Exception) {
            failed=true
            throw IllegalStateException("Private notification state unavailable")
        }
    }
    private fun time(previous:DisplayState?):Long {
        val at=now()
        check(at>=0 && (previous==null || at>=previous.highWater)) { "Notification clock moved backwards" }
        return at
    }
    @Synchronized fun enabled(binding:DisplayBinding):Boolean {
        val previous=storage { store.value }
        time(previous)
        return previous?.enabled==true && previous.binding==binding
    }
    @Synchronized fun enable(binding:DisplayBinding) {
        check(notifications.permitted()) { "Enable system notification permission and channel first" }
        val previous=storage { store.value }
        val at=time(previous)
        // The wire envelope binds device/generation, not connector subscription.
        // Renewed consent after endpoint rotation must not revive old ciphertext.
        val sameDevice=previous?.binding?.let { it.localId==binding.localId &&
            it.deviceId==binding.deviceId && it.generation==binding.generation }==true
        val retained=if (sameDevice) checkNotNull(previous).receipts.filter { it.expiresAt>at } else emptyList()
        storage { store.value=DisplayState(binding,true,at,retained) }
    }
    @Synchronized fun disable() {
        try { storage {
            val previous=store.value
            if (previous!=null) store.value=previous.copy(enabled=false)
        } } finally { notifications.cancel() }
    }
    @Synchronized fun disableInstance(instance:String) {
        val previous=storage { store.value } ?: return
        if (previous.binding.instance==instance) disable()
    }
    @Synchronized fun message(binding:DisplayBinding, event:DisplayEvent) {
        val previous=storage { store.value } ?: return
        val at=time(previous)
        if (!previous.enabled || previous.binding!=binding || event.deviceId!=binding.deviceId ||
            event.generation!=binding.generation || at<event.issuedAt || at>=event.expiresAt ||
            !notifications.permitted()) return
        val retained=previous.receipts.filter { it.expiresAt>at }
        if (retained.any { it.receiptId==event.receiptId }) return
        // Never evict a live receipt to make room for a replay.
        if (retained.size>=128) return
        val target=if(event.accountId!=null && event.sourceId!=null && event.kind in TARGET_KINDS) DisplayTarget(event.eventId,event.accountId,event.sourceId,event.kind) else null
        storage { store.value=previous.copy(highWater=at,receipts=retained+DisplayReceipt(event.receiptId,event.expiresAt,target)) }
        notifications.post(event.kind,event.receiptId)
    }
    /** Read an admitted receipt without consuming it, so an access change cannot lose a tap. */
    @Synchronized fun admittedReceipt(binding:DisplayBinding,receiptId:String):DisplayReceipt? {
        if(!canonicalUuid(receiptId))return null
        val previous=storage { store.value } ?: return null
        val at=time(previous)
        if(!previous.enabled || previous.binding!=binding)return null
        return previous.receipts.find { it.receiptId==receiptId && it.expiresAt>at }
    }
    /** Clear only the selected target while retaining the receipt's replay protection. */
    @Synchronized fun ack(binding:DisplayBinding,receiptId:String) {
        if(!canonicalUuid(receiptId))return
        val previous=storage { store.value } ?: return
        val at=time(previous)
        if(previous.binding!=binding)return
        storage { store.value=previous.copy(highWater=at,receipts=previous.receipts.map {
            if(it.receiptId==receiptId)it.copy(target=null) else it
        }) }
    }

}
