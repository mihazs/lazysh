package app.lazysh.client

import java.io.File

/**
 * Wry writes each Photo capture to the app's Pictures directory as `JPEG_<time>_<random>.jpg` and never deletes it (#5292).
 * Only a live page can still be reading one, so a new activity, which has a new page, removes them all.
 */
internal fun deleteCaptureFiles(pictures: File?) {
    pictures?.listFiles { file -> file.isFile && file.name.startsWith("JPEG_") && file.name.endsWith(".jpg") }
        ?.forEach { it.delete() }
}
