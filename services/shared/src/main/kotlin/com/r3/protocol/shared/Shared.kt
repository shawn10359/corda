package com.r3.protocol.shared

import java.util.Properties

object Shared {
    /**
     * Reads the build-version.properties resource that corda.java-conventions generates from the Gradle project
     * version. A resource rather than the jar manifest because Jib images lay out classes without the jar, dropping
     * its manifest.
     */
    fun buildVersion(): String {
        val stream = object {}.javaClass.getResourceAsStream("/META-INF/build-info.properties")
            ?: return "(version unknown)"
        return stream.use { input ->
            Properties().apply { load(input) }.getProperty("build.version") ?: "(version unknown)"
        }
    }
}
