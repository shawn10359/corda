import com.google.cloud.tools.jib.gradle.JibExtension
import dev.detekt.gradle.Detekt
import io.ktor.plugin.features.DockerExtension
import io.ktor.plugin.features.DockerImageRegistry
import io.ktor.plugin.features.KtorExtension
import org.gradle.accessors.dm.LibrariesForLibs
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile

plugins {
    id("corda.java-conventions")
    id("org.jetbrains.kotlin.jvm")
    id("dev.detekt")
}

pluginManager.withPlugin("io.ktor.plugin") {
    val javaVersion = java.toolchain.languageVersion.map { it.asInt() }
    val dockerHubRegistry = providers.environmentVariable("DOCKERHUB_REGISTRY").orElse("docker.io")
    // CI sets JRE_BASE_IMAGE to the distroless image it builds from .ci/docker/distroless-jre.
    // Local builds fall back to Temurin's Ubuntu image of the same release.
    val baseImage = providers.environmentVariable("JRE_BASE_IMAGE").orElse(
        dockerHubRegistry.zip(providers.gradleProperty("temurinVersion")) { registry, version ->
            "$registry/library/eclipse-temurin:$version-jre"
        },
    )

    (the<KtorExtension>() as ExtensionAware).extensions.configure<DockerExtension> {
        customBaseImage = baseImage
        // This is still required even though the base image has been set explicitly
        jreVersion = javaVersion.map(JavaVersion::toVersion)
        imageTag = provider { project.version.toString() }
        // Where `publishImage` pushes to. The credential providers are only resolved when that
        // task actually runs, so local builds don't need them set.
        externalRegistry = DockerImageRegistry.externalRegistry(
            username = providers.environmentVariable("CORDA_ARTIFACTORY_USERNAME"),
            password = providers.environmentVariable("CORDA_ARTIFACTORY_PASSWORD"),
            project = localImageName,
            hostname = providers.environmentVariable("DEPLOYMENT_DOCKER_REGISTRY"),
        )
    }
    val imageName = (the<KtorExtension>() as ExtensionAware).extensions.getByType<DockerExtension>().localImageName
    extensions.configure<JibExtension> {
        // Ktor's customBaseImage only feeds Ktor's own image tasks; the bare jibDockerBuild task
        // reads jib.from.image.
        from.image = baseImage.get()
        // Standard OCI labels (https://github.com/opencontainers/image-spec/blob/main/annotations.md),
        container.labels.put("org.opencontainers.image.title", imageName)
        container.labels.put("org.opencontainers.image.source", "https://github.com/corda/corda-protocol-mvp")
        container.labels.put("org.opencontainers.image.version", provider { project.version.toString() })
        container.labels.put(
            "org.opencontainers.image.revision",
            providers.exec { commandLine("git", "rev-parse", "HEAD") }.standardOutput.asText.map { it.trim() },
        )
    }
}

val libs = the<LibrariesForLibs>()

dependencies {
    testImplementation(kotlin("test"))
    detektPlugins(libs.detekt.ktlint.wrapper)
}

tasks.withType<KotlinCompile>().configureEach {
    compilerOptions {
        javaParameters = true
        allWarningsAsErrors = true
    }
}

// TODO Current version of Kotlin does not support Java 27
tasks.withType<JavaCompile>().configureEach {
    options.release = 26
}

detekt {
    config.setFrom(rootProject.file("detekt.yml"))
    buildUponDefaultConfig = true
}

// TODO detekt's bundled compiler (Kotlin 2.3) rejects jvm-targets above 25, so do not let it default
//  to the toolchain version. Remove when detekt's embedded Kotlin is updated.
tasks.withType<Detekt>().configureEach {
    jvmTarget = "25"
}
