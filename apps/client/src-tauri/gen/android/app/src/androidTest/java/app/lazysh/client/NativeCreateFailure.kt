package app.lazysh.client

/** The debug-only switch (terminal_core.rs) that makes the core's `terminal_core_open` refuse; answers the previous setting. */
internal object NativeCreateFailure {
    @JvmStatic external fun swap(enabled: Boolean): Boolean
}
