package com.r3.protocol.indexer.derive.dispatch.core.support

import java.io.PrintWriter
import java.lang.reflect.InvocationHandler
import java.lang.reflect.Proxy
import java.sql.Connection
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
import java.util.logging.Logger
import javax.sql.DataSource

internal fun noOpDataSource(
    commitCount: AtomicInteger,
    commitCalled: CountDownLatch,
    onCommit: () -> Unit,
): DataSource = object : DataSource {
    override fun getConnection(): Connection = noOpConnection(commitCount, commitCalled, onCommit)

    override fun getConnection(username: String?, password: String?): Connection =
        noOpConnection(commitCount, commitCalled, onCommit)

    override fun getLogWriter() = null

    override fun setLogWriter(out: PrintWriter?) = Unit

    override fun setLoginTimeout(seconds: Int) = Unit

    override fun getLoginTimeout(): Int = 0

    override fun getParentLogger(): Logger = Logger.getGlobal()

    override fun <T> unwrap(iface: Class<T>?): T {
        throw UnsupportedOperationException("unwrap is not supported")
    }

    override fun isWrapperFor(iface: Class<*>?): Boolean = false
}

private fun noOpConnection(
    commitCount: AtomicInteger,
    commitCalled: CountDownLatch,
    onCommit: () -> Unit,
): Connection {
    val handler = InvocationHandler { _, method, _ ->
        when (method.name) {
            "setAutoCommit", "rollback", "close" -> Unit

            "commit" -> {
                onCommit()
                commitCount.incrementAndGet()
                commitCalled.countDown()
            }

            "isWrapperFor" -> false

            "unwrap" -> throw UnsupportedOperationException("unwrap is not supported")

            "toString" -> "NoOpConnection"

            "hashCode" -> System.identityHashCode(commitCount)

            "equals" -> false

            else -> throw UnsupportedOperationException("Unexpected Connection method: ${method.name}")
        }
    }

    return Proxy.newProxyInstance(
        Connection::class.java.classLoader,
        arrayOf(Connection::class.java),
        handler,
    ) as Connection
}
