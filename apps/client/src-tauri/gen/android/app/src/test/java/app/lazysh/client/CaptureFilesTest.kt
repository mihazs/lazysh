package app.lazysh.client

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CaptureFilesTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun deletesOnlyTheCaptureFiles() {
        val pictures = temporary.newFolder("Pictures")
        // A finished capture and the empty file a cancelled camera leaves behind.
        File(pictures, "JPEG_20261228_180000_123456789.jpg").writeText("photo")
        File(pictures, "JPEG_20261228_180100_987654321.jpg").createNewFile()
        for (name in listOf("holiday.jpg", "JPEG_notes.txt", "scan.JPEG_1.jpg")) File(pictures, name).writeText("kept")
        File(pictures, "JPEG_folder.jpg").mkdir()
        deleteCaptureFiles(pictures)
        assertEquals(listOf("JPEG_folder.jpg", "JPEG_notes.txt", "holiday.jpg", "scan.JPEG_1.jpg"), pictures.list()!!.sorted())
    }

    @Test fun missingStorageIsIgnored() {
        deleteCaptureFiles(null)
        deleteCaptureFiles(File(temporary.root, "absent"))
    }
}
