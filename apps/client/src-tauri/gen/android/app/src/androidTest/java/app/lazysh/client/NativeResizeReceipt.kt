package app.lazysh.client

/** Debug-app receipt for resize requests during the owned SSH grid test. */
internal object NativeResizeReceipt {
    @JvmStatic external fun arm(session: String): Boolean
    @JvmStatic external fun take(session: String): String?
}
