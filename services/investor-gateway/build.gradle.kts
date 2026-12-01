plugins {
    id("corda.kotlin-conventions")
    alias(libs.plugins.kotlin.serialization)
    application
    alias(libs.plugins.ktor)
}

dependencies {
    implementation(platform(libs.jackson.bom))
    implementation(platform(libs.netty.bom))

    implementation(project(":shared"))
    implementation(libs.kotlin.logging.jvm)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.ktor.client.cio.jvm)
    implementation(libs.ktor.client.content.negotiation.jvm)
    implementation(libs.ktor.client.core.jvm)
    implementation(libs.ktor.serialization.kotlinx.json.jvm)
    implementation(libs.ktor.server.content.negotiation.jvm)
    implementation(libs.ktor.server.core.jvm)
    implementation(libs.ktor.server.cors.jvm)
    implementation(libs.ktor.server.netty.jvm)
    implementation(libs.ktor.server.status.pages.jvm)
    implementation(libs.logback.classic)
    implementation(libs.solana.toolkit.core)

    testImplementation(libs.awaitility.kotlin)
    testImplementation(libs.jackson.databind)
    testImplementation(libs.json.unit.assertj)
    testImplementation(libs.ktor.server.test.host.jvm)
}

// Serialises a sample ComplianceAttestationMessage with the vault-core Rust code (the
// source of truth for the on-wire format) and captures it for the gateway conformance
// test, so the hand-written Kotlin serializer is checked against live Rust output rather
// than a committed fixture. Runs in the same repo where `cargo` builds the programs.
// Serialises a sample ComplianceAttestationMessage with the vault-core Rust code (the
// source of truth for the on-wire format) and captures it for the gateway conformance
// test, so the hand-written Kotlin serializer is checked against live Rust output rather
// than a committed fixture. Runs in the same repo where `cargo` builds the programs.
val generateAttestationMessage = tasks.register<Exec>("generateAttestationMessage") {
    val outFile = layout.buildDirectory.file("generated/compliance-attestation-message.b64").get().asFile
    description = "Emit the canonical ComplianceAttestationMessage serialization via vault-core."
    workingDir = rootDir.parentFile // services/ -> repo root (the cargo workspace)
    outputs.file(outFile)
    // Tracking the vault-core sources across the gradle/cargo boundary is brittle, so always
    // run and let cargo's own incremental build keep it cheap. Guarantees a fresh vector.
    outputs.upToDateWhen { false }
    doFirst { outFile.parentFile.mkdirs() }
    commandLine(
        "cargo", "run", "--quiet", "--features", "attestation-message-bin",
        "-p", "vault-core", "--bin", "compliance_attestation_message",
        "--", outFile.absolutePath,
    )
}

tasks.test {
    dependsOn(generateAttestationMessage)
    val shadowJar = tasks.shadowJar.flatMap { it.archiveFile }
    val messageFile = generateAttestationMessage.get().outputs.files.singleFile
    inputs.files(shadowJar, messageFile)
    doFirst {
        systemProperty("test.gateway.jar", shadowJar.get().asFile.absolutePath)
        systemProperty("test.attestation.message.b64", messageFile.readText().trim())
    }
}

application {
    mainClass = "com.corda.investorgateway.ApplicationKt"
}

ktor {
    docker {
        localImageName = "investor-gateway"
    }
}

tasks.shadowJar {
    // https://gradleup.com/shadow/configuration/merging
    duplicatesStrategy = DuplicatesStrategy.INCLUDE
    mergeServiceFiles()
}
