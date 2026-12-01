plugins {
    `kotlin-dsl`
}

// TODO Precompiled script plugins are compiled by Gradle's embedded Kotlin (2.3.20 in Gradle 9.5),
//  which caps the JVM target at 25. Remove when Gradle's embedded Kotlin is updated.
java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(25)
    }
}

dependencies {
    implementation(plugin(libs.plugins.test.logger))
    implementation(plugin(libs.plugins.spotless))
    implementation(plugin(libs.plugins.errorprone))
    implementation(plugin(libs.plugins.nullaway))
    // https://github.com/gradle/gradle/issues/15383#issuecomment-779893192
    implementation(files(libs.javaClass.superclass.protectionDomain.codeSource.location))
    implementation(plugin(libs.plugins.kotlin.jvm))
    implementation(plugin(libs.plugins.detekt))
    implementation(plugin(libs.plugins.ktor))
    implementation(plugin(libs.plugins.jib))
}

fun plugin(p: Provider<PluginDependency>): Provider<String> {
    return p.map { "${it.pluginId}:${it.pluginId}.gradle.plugin:${it.version}" }
}
