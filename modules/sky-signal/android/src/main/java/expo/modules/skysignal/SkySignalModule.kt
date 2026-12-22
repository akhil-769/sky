/*
 * Expo bridge for the Android SignalCore. One entry point, `call(op, json)`:
 * byte arrays travel as base64 inside JSON, so the JS adapter (../../../../../../../index.ts)
 * is identical on Android and iOS and the bridge has no per-type conversions to
 * get wrong. The work runs off the JS thread. No key material is logged.
 */
package expo.modules.skysignal

import android.util.Base64
import app.sky.signal.SignalDispatch
import expo.modules.core.errors.CodedException
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI

class SignalOperationException(op: String, cause: Throwable) :
  // Only the exception's class name crosses to JS: messages could quote key data.
  CodedException("signal $op failed: ${cause.javaClass.simpleName}")

private val dispatcher = SignalDispatch(
  { Base64.decode(it, Base64.NO_WRAP) },
  { Base64.encodeToString(it, Base64.NO_WRAP) },
)

/**
 * Network Protection (Phase 7): send every connection SKY makes through one proxy
 * (Tor's SOCKS port from Orbot, or the person's own SOCKS5/HTTP proxy).
 *
 * The process-wide ProxySelector is what OkHttp (React Native's fetch AND WebSocket)
 * uses when no proxy is set on the client, so nothing goes around it. It FAILS CLOSED:
 * the only route offered is the proxy, so if the proxy is down, SKY can't connect
 * rather than quietly connecting directly. With SOCKS, OkHttp hands the proxy the
 * host name unresolved, so DNS lookups happen at the proxy (over Tor), not here.
 * TLS stays end to end to SKY's server, so certificate pinning still applies.
 * Loopback (a development server on this device) is never proxied.
 */
private class SkyProxySelector(private val proxy: Proxy) : ProxySelector() {
  override fun select(uri: URI?): List<Proxy> {
    val h = uri?.host?.trim('[', ']') ?: return listOf(proxy)
    return if (h == "localhost" || h == "127.0.0.1" || h == "::1") listOf(Proxy.NO_PROXY) else listOf(proxy)
  }
  override fun connectFailed(uri: URI?, sa: SocketAddress?, ioe: IOException?) { /* no fallback, on purpose */ }
}

private val systemSelector: ProxySelector? = ProxySelector.getDefault()
private val HOST = Regex("^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$|^[0-9A-Fa-f:]{2,39}$")

@ExpoModule("SkySignal")
class SkySignalModule : Module() {
  /** kind: "socks" or "http". Applies to connections opened from now on. */
  @JS
  fun setNetworkProxy(kind: String, host: String, port: Int): Boolean {
    if (port !in 1..65535 || !HOST.matches(host) || (kind != "socks" && kind != "http")) return false
    val type = if (kind == "socks") Proxy.Type.SOCKS else Proxy.Type.HTTP
    ProxySelector.setDefault(SkyProxySelector(Proxy(type, InetSocketAddress(host, port))))
    return true
  }

  /** Back to the phone's own network settings. */
  @JS
  fun clearNetworkProxy(): Boolean {
    ProxySelector.setDefault(systemSelector)
    return true
  }

  @JS
  suspend fun call(op: String, args: String): String = withContext(Dispatchers.Default) {
    try {
      dispatcher.dispatch(op, JSONObject(args)).toString()
    } catch (e: Exception) {
      throw SignalOperationException(op, e)
    }
  }
}
