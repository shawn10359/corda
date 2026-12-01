package com.r3.protocol.indexer.support

import com.r3.protocol.indexer.migrateSchema
import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import org.junit.jupiter.api.extension.AfterAllCallback
import org.junit.jupiter.api.extension.BeforeAllCallback
import org.junit.jupiter.api.extension.ExtensionContext
import org.junit.jupiter.api.extension.ParameterContext
import org.junit.jupiter.api.extension.ParameterResolver
import org.testcontainers.postgresql.PostgreSQLContainer
import java.util.concurrent.atomic.AtomicInteger

/**
 * Gives each test class its own Flyway-migrated database, exposed as a [HikariDataSource].
 *
 * There is one shared Postgres container to reduce the overhead of starting new a container each time. Isolation
 * is preserved at the database level: each class migrates a fresh, empty database.
 */
class PostgresExtension : BeforeAllCallback, AfterAllCallback, ParameterResolver {
    lateinit var dataSource: HikariDataSource
        private set

    override fun beforeAll(context: ExtensionContext) {
        dataSource = HikariDataSource(
            HikariConfig().apply {
                jdbcUrl = createNewDatabase()
                username = container.username
                password = container.password
                maximumPoolSize = 3
                driverClassName = "org.postgresql.Driver"
                poolName = "indexer-test-hikari"
            }
        )

        migrateSchema(dataSource)
    }

    override fun afterAll(context: ExtensionContext) {
        dataSource.close()
    }

    override fun supportsParameter(parameterContext: ParameterContext, extensionContext: ExtensionContext): Boolean {
        val type = parameterContext.parameter.type
        return type == HikariDataSource::class.java || type == IndexerDatabase::class.java
    }

    override fun resolveParameter(parameterContext: ParameterContext, extensionContext: ExtensionContext): Any {
        return when (parameterContext.parameter.type) {
            IndexerDatabase::class.java -> IndexerDatabase(dataSource)
            else -> dataSource
        }
    }

    private companion object {
        private val container = PostgreSQLContainer(System.getProperty("test.postgres.image"))
            .withDatabaseName("postgres")
            .withUsername("postgres")
            .withPassword("postgres")
            .apply { start() }

        private val databaseCounter = AtomicInteger()

        /** Creates an empty database on the shared container for one test class to migrate and own. */
        fun createNewDatabase(): String {
            val name = "indexer_test_${databaseCounter.incrementAndGet()}"
            container.createConnection("").use { connection ->
                connection.createStatement().use { statement -> statement.execute("""CREATE DATABASE "$name"""") }
            }
            return "jdbc:postgresql://${container.host}:${container.firstMappedPort}/$name"
        }
    }
}
