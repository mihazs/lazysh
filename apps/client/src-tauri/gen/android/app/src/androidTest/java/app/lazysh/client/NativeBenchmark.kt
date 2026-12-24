package app.lazysh.client

internal object NativeBenchmark {
    /** Presented byte watermark, its CLOCK_MONOTONIC timestamp, and current parsed input bytes. */
    @JvmStatic external fun presented(session: String): LongArray?
    /** Microseconds the renderer thread spent on each frame presented since the last call. */
    @JvmStatic external fun frameCosts(session: String): LongArray?
}
