import org.gradle.api.artifacts.repositories.MavenArtifactRepository
import org.gradle.api.credentials.HttpHeaderCredentials
import org.gradle.authentication.http.HttpHeaderAuthentication

pluginManagement {
    includeBuild("build-logic")
    // pluginManagement is hoisted out of normal script execution, so it can't reference the
    // r3Artifactory() helper defined below
    repositories {
        gradlePluginPortal()
        mavenLocal {
            content {
                includeVersionByRegex(".*", ".*", ".*-SNAPSHOT")
            }
        }
        mavenCentral()
        maven {
            url = uri("https://software.r3.com/artifactory/corda-lib")
            val referenceToken = System.getenv("CORDA_ARTIFACTORY_REFERENCE_TOKEN")
                ?: System.getenv("CORDA_ARTIFACTORY_BEARER_TOKEN")
            if (!referenceToken.isNullOrBlank()) {
                credentials(HttpHeaderCredentials::class) {
                    name = "Authorization"
                    value = "Bearer $referenceToken"
                }
                authentication {
                    create<HttpHeaderAuthentication>("header")
                }
            } else {
                credentials {
                    username = System.getenv("CORDA_ARTIFACTORY_USERNAME")
                    password = System.getenv("CORDA_ARTIFACTORY_PASSWORD")
                }
            }
        }
    }
}

plugins {
    // Apply the foojay-resolver plugin to allow automatic download of JDKs
    id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"
}

// Adopt the Gradle 10 behaviour early: implicit property/method resolution from parent projects is
// deprecated in 9.6 and removed in 10.
enableFeaturePreview("NO_IMPLICIT_LOOKUP_IN_PARENT_PROJECTS")

include(
    "indexer",
    "investor-gateway",
    "shared",
)

dependencyResolutionManagement {
    @Suppress("UnstableApiUsage")
    repositories {
        mavenLocal {
            content {
                includeVersionByRegex(".*", ".*", ".*-SNAPSHOT")
            }
        }
        mavenCentral()
        maven { r3Artifactory("corda-dependencies") }
        maven { r3Artifactory("corda-lib") }
        maven { url = uri("https://download.corda.net/maven/corda-dependencies") }
    }
}

fun MavenArtifactRepository.r3Artifactory(repo: String) {
    url = uri("https://software.r3.com/artifactory/$repo")
    val referenceToken = System.getenv("CORDA_ARTIFACTORY_REFERENCE_TOKEN")
        ?: System.getenv("CORDA_ARTIFACTORY_BEARER_TOKEN")
    if (!referenceToken.isNullOrBlank()) {
        credentials(HttpHeaderCredentials::class) {
            name = "Authorization"
            value = "Bearer $referenceToken"
        }
        authentication {
            create<HttpHeaderAuthentication>("header")
        }
    } else {
        credentials {
            username = System.getenv("CORDA_ARTIFACTORY_USERNAME")
            password = System.getenv("CORDA_ARTIFACTORY_PASSWORD")
        }
    }
}
