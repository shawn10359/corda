plugins {
    id("corda.kotlin-conventions")
    alias(libs.plugins.kotlin.serialization)
}

dependencies {
    implementation(libs.kotlin.logging.jvm)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.ktor.server.core.jvm)
    implementation(libs.sava.core)
}
