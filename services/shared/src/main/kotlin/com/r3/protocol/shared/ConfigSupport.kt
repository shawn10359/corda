package com.r3.protocol.shared

import com.typesafe.config.Config
import com.typesafe.config.ConfigRenderOptions
import com.typesafe.config.ConfigValueFactory
import io.ktor.server.config.HoconApplicationConfig
import io.ktor.server.config.getAs

/**
 * Deserializes the [path] subtree of this config into [T] via kotlinx-serialization. Required keys
 * absent from the resolved config fail fast with a `MissingFieldException`.
 */
inline fun <reified T> Config.loadSection(path: String): T = HoconApplicationConfig(this).config(path).getAs()

/**
 * Renders the [rootPath] config subtree for startup logging, with per-value origin comments (e.g.
 * `# application.conf: 12` or `# system properties`) so operators can trace where each value came
 * from. Values at [secretPaths] (relative to [rootPath]) are redacted to `***`; redaction happens
 * here because this render path bypasses the [Secret] serializer that otherwise masks them.
 */
fun Config.renderForLog(rootPath: String, secretPaths: List<String>): String {
    val redacted = secretPaths.fold(getConfig(rootPath)) { acc, path ->
        if (acc.hasPath(path)) acc.withValue(path, ConfigValueFactory.fromAnyRef("***")) else acc
    }
    return redacted.root().render(HOCON_RENDER)
}

private val HOCON_RENDER: ConfigRenderOptions = ConfigRenderOptions.concise()
    .setOriginComments(true)
    .setJson(false)
    .setFormatted(true)
