import org.jooq.meta.jaxb.ForcedType
import org.jooq.meta.jaxb.Generate

plugins {
    id("corda.kotlin-conventions")
    alias(libs.plugins.jooq.docker)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ktor)
    alias(libs.plugins.solana.java.codegen)
    application
}

dependencies {
    implementation(platform(libs.jackson.bom))
    implementation(platform(libs.netty.bom))

    implementation(project(":shared"))
    implementation(libs.caffeine)
    implementation(libs.flyway.core)
    implementation(libs.flyway.database.postgresql)
    implementation(libs.hikaricp)
    implementation(libs.jackson.databind)
    implementation(libs.jooq)
    implementation(libs.kotlin.logging.jvm)
    implementation(libs.kotlinx.coroutines.core)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.ktor.serialization.kotlinx.json.jvm)
    implementation(libs.ktor.server.content.negotiation.jvm)
    implementation(libs.ktor.server.core.jvm)
    implementation(libs.ktor.server.netty.jvm)
    implementation(libs.ktor.server.resources.jvm)
    implementation(libs.ktor.server.status.pages.jvm)
    implementation(libs.sava.core)
    implementation(libs.sava.rpc)
    implementation(libs.solana.toolkit.core)

    runtimeOnly(libs.logback.classic)
    runtimeOnly(libs.postgres.driver)

    testImplementation(platform(libs.testcontainers.bom))
    testImplementation(libs.awaitility.kotlin)
    testImplementation(libs.json.unit.assertj)
    testImplementation(libs.ktor.server.test.host.jvm)
    testImplementation(libs.mockk)
    testImplementation(libs.solana.toolkit.testing)
    testImplementation(libs.testcontainers.postgresql)

    // The JDBC driver the codegen plugin uses to connect to the Postgres container.
    jooqCodegen(libs.postgres.driver)
}

// `-PskipProgramBuild` skips the program build and consumes the existing
// target/deploy/*.so and target/idl/*.json as-is.
// The task's output paths still resolve when skipped, so downstream codegen reads the files on disk.
val skipProgramBuild = providers.gradleProperty("skipProgramBuild").isPresent

val buildPrograms = tasks.register<BuildPrograms>("buildPrograms") {
    description = "Build the programs"
    enabled = !skipProgramBuild
}

solanaCodegen {
    programs {
        register("vault") {
            idl = buildPrograms.flatMap { it.vaultIdl }
            packageName = "com.r3.protocol.indexer.idl.vault"
        }
        register("oracle-wrapper") {
            idl = buildPrograms.flatMap { it.oracleWrapperIdl }
            packageName = "com.r3.protocol.indexer.idl.oracle_wrapper"
        }
    }
}

// Codegen runs against a real Postgres in a Testcontainers-managed Docker container: the plugin
// pulls the image, applies the Flyway migrations under src/main/resources/db/migration, runs jOOQ
// codegen against the resulting live schema, then tears the container down.
val postgresImage = "postgres:${libs.versions.postgres.image.get()}"

jooq {
    withContainer {
        image {
            name = postgresImage
        }
    }
}

tasks.generateJooqClasses {
    schemas = listOf("public")
    basePackageName = "com.r3.protocol.indexer.jooq"
    includeFlywayTable = false
    usingJavaConfig {
        withName("org.jooq.codegen.KotlinGenerator")
        database.withForcedTypes(
            ForcedType()
                .withUserType("software.sava.core.accounts.PublicKey")
                // Anchored on the solana_pubkey domain, so every pubkey column maps automatically.
                .withIncludeTypes("solana_pubkey")
                // Expression is inlined verbatim into the generated Kotlin, so it must be Kotlin
                // syntax. Lambdas (not method refs) pin the overloaded fromBase58Encoded.
                .withConverter(
                    "org.jooq.Converter.ofNullable(" +
                            "String::class.java, software.sava.core.accounts.PublicKey::class.java, " +
                            "{ software.sava.core.accounts.PublicKey.fromBase58Encoded(it) }, " +
                            "{ it.toBase58() })",
                ),
        )
        withGenerate(
            Generate()
                .withDaos(false)
                .withPojos(false)
                // Typed record classes for INSERT/UPDATE; the code uses jOOQ DSL directly so no POJOs/DAOs.
                .withRecords(true)
                .withKotlinNotNullRecordAttributes(true),
        )
    }
}

// The gates the target cluster has not activated, which the tests leave off in their validator's
// genesis so it does not run ahead of the cluster the programs deploy to. Read from the cluster on
// every run rather than committed, so a gate activating shows up as the tests exercising it.
val repoRoot = rootProject.layout.projectDirectory.dir("..")
val inactiveFeatures = tasks.register<Exec>("inactiveFeatures") {
    description = "Records the feature gates the target cluster has not activated."
    workingDir = repoRoot.asFile
    commandLine("./scripts/inactive-solana-features.sh")
    outputs.file(repoRoot.file("target/inactive-solana-features.txt"))
    outputs.upToDateWhen { false }
}

tasks.test {
    val shadowJar = tasks.shadowJar.flatMap { it.archiveFile }
    val vaultSo = buildPrograms.flatMap { it.vaultSo }
    val oracleWrapperSo = buildPrograms.flatMap { it.oracleWrapperSo }
    val inactiveFeaturesFile = inactiveFeatures.map { it.outputs.files.singleFile }
    inputs.files(shadowJar, vaultSo, oracleWrapperSo, inactiveFeaturesFile)
    systemProperty("test.postgres.image", postgresImage)
    doFirst {
        systemProperty("test.indexer.jar", shadowJar.get().asFile.absolutePath)
        systemProperty("test.vault.so", vaultSo.get().asFile.absolutePath)
        systemProperty("test.oracle_wrapper.so", oracleWrapperSo.get().asFile.absolutePath)
        systemProperty("test.inactive.solana.features", inactiveFeaturesFile.get().absolutePath)
    }
}

application {
    mainClass = "com.r3.protocol.indexer.EntryPointKt"
}

ktor {
    docker {
        localImageName = "indexer"
    }
}

tasks.shadowJar {
    // https://gradleup.com/shadow/configuration/merging
    duplicatesStrategy = DuplicatesStrategy.INCLUDE
    mergeServiceFiles()
}

abstract class BuildPrograms : Exec() {
    @get:OutputFile
    abstract val oracleWrapperSo: RegularFileProperty

    @get:OutputFile
    abstract val oracleWrapperIdl: RegularFileProperty

    @get:OutputFile
    abstract val vaultSo: RegularFileProperty

    @get:OutputFile
    abstract val vaultIdl: RegularFileProperty

    init {
        val repoRoot = project.rootProject.layout.projectDirectory.dir("..")

        inputs.files(
            project.fileTree(repoRoot.dir("packages")) {
                exclude("*/target/**")
                exclude("test-support/**")
            },
            project.fileTree(repoRoot.dir("programs")) {
                exclude("*/target/**")
            },
            repoRoot.file("Cargo.toml"),
            repoRoot.file("Cargo.lock"),
            repoRoot.file("Anchor.toml"),
            repoRoot.file("rust-toolchain.toml"),
            repoRoot.file("scripts/build-programs.sh"),
            repoRoot.file("scripts/build-idls.sh"),
            repoRoot.file("scripts/lib/common.sh"),
        ).withPropertyName("programSources")

        oracleWrapperSo = repoRoot.file("target/deploy/oracle_wrapper.so")
        oracleWrapperIdl = repoRoot.file("target/idl/oracle_wrapper.json")

        vaultSo = repoRoot.file("target/deploy/vault.so")
        vaultIdl = repoRoot.file("target/idl/vault.json")

        workingDir = repoRoot.asFile
        executable = repoRoot.file("scripts/build-programs.sh").asFile.absolutePath
        args = listOf("--oracle-mode", "local")
    }
}
