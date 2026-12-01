import net.ltgt.gradle.errorprone.errorprone
import net.ltgt.gradle.nullaway.nullaway
import org.gradle.accessors.dm.LibrariesForLibs

plugins {
    java
    checkstyle
    id("com.adarshr.test-logger")
    id("com.diffplug.spotless")
    id("net.ltgt.errorprone")
    id("net.ltgt.nullaway")
}

// CI sets BUILD_VERSION once per pipeline run (see .ci/Jenkinsfile) so every artifact carries the same version.
version = providers.environmentVariable("BUILD_VERSION").getOrElse("0.0.0-dev")

java {
    toolchain {
        languageVersion = providers.gradleProperty("temurinVersion")
            .map { JavaLanguageVersion.of(it.takeWhile(Char::isDigit).toInt()) }
    }
}

val libs = the<LibrariesForLibs>()

dependencies {
    errorprone(libs.nullaway.core)
    errorprone(libs.errorprone.core)

    implementation(libs.jspecify)

    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.core)
    testImplementation(libs.assertj.core)

    testRuntimeOnly(libs.junit.platform.launcher)
    testRuntimeOnly(libs.slf4j.simple)
}

tasks.withType<JavaCompile>().configureEach {
    options.compilerArgs.addAll(listOf("-parameters", "-Xlint:all", "-Werror"))
    // Only run NullAway
    options.errorprone {
        disableAllChecks = true
        nullaway {
            error()
        }
    }
}

nullaway {
    onlyNullMarked = true
    jspecifyMode = true
}

spotless {
    java {
        // Only check sources we own — skip anything under build/ (generated or extracted output).
        target("src/**/*.java")
        removeUnusedImports()
        // Non-static imports first, blank line, then static imports. Matches
        // CustomImportOrder in config/checkstyle/checkstyle.xml.
        importOrder("", "\\#")
        formatAnnotations()
        endWithNewline()
        trimTrailingWhitespace()
    }
    sql {
        target("src/**/*.sql")
        prettier(
            mapOf(
                "prettier" to "3.8.4",
                "prettier-plugin-sql" to "0.20.0",
            ),
        ).config(
            mapOf(
                "plugins" to listOf("prettier-plugin-sql"),
                "language" to "postgresql",
                "keywordCase" to "upper",
                "tabWidth" to 4,
            ),
        )
    }
}

checkstyle {
    toolVersion = libs.versions.checkstyle.get()
    isIgnoreFailures = false
    maxWarnings = 0
}

tasks.withType<Checkstyle>().configureEach {
    // Checkstyle's grammar doesn't accept annotations on module declarations
    // (e.g. `@NullMarked module ...`), and module-info has no style worth checking.
    exclude("**/module-info.java")
    // Only check sources we own — skip anything under build/ (generated or extracted output).
    val buildDir = layout.buildDirectory.get().asFile
    source = source.asFileTree.matching {
        exclude { it.file.startsWith(buildDir) }
    }
    reports {
        html.required = true
        xml.required = false
    }
}

// This needs to be a resource because Jib images lay out classes without the jar.
tasks.processResources {
    val versionString = version.toString()
    val outputDir = destinationDir
    inputs.property("buildVersion", versionString)
    doLast {
        val buildInfo = outputDir.resolve("META-INF/build-info.properties")
        buildInfo.parentFile.mkdirs()
        buildInfo.writeText("build.version=$versionString\n")
    }
}

tasks.withType<Test>().configureEach {
    useJUnitPlatform()
    // Run test classes concurrently across forked JVMs. A fork can spin up its own containers and a
    // validator, so keep it modest; override with -PtestForks.
    maxParallelForks = (findProperty("testForks") as String?)?.toInt() ?: 2
    val tempDir = layout.buildDirectory.dir("junit-temp").get().asFile
    systemProperty("java.io.tmpdir", tempDir.absolutePath)
    doFirst { tempDir.mkdirs() }
}

tasks.withType<Jar>().configureEach {
    manifest {
        attributes["Implementation-Version"] = version
    }
}
