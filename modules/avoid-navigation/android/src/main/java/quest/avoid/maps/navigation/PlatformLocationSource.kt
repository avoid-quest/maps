package quest.avoid.maps.navigation

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat

/** Provider notifications can be queued across a toggle or Stop. Check the
 * current registered providers, and fence out fixes from before re-enabling. */
internal class ProviderAvailability(
  private val registered: Set<String>,
  private val enabled: (String) -> Boolean,
  private val nowNanos: () -> Long,
  private val changed: (Boolean) -> Unit,
) {
  private var disabled = false
  private var earliestFixNanos = 0L

  /** A null provider means an explicit registration, including Retry. */
  fun refresh(provider: String? = null): List<String> {
    if (provider != null && provider !in registered) return emptyList()
    val active = registered.filter(enabled)
    if (active.isEmpty()) {
      val notify = !disabled || provider == null
      disabled = true
      if (notify) changed(false)
    } else if (disabled) {
      disabled = false
      earliestFixNanos = nowNanos()
      changed(true)
    }
    return active
  }

  fun accepts(provider: String?, sampleNanos: Long): Boolean =
    !disabled && provider != null && provider in registered && sampleNanos >= earliestFixNanos && enabled(provider)
}

/**
 * Platform LocationManager only: GPS, the AOSP platform fused provider (API 31+) and the network
 * provider when the system offers them; each delivers fixes only while enabled. No Play services. Last-known fixes are seeded through the
 * same session policy, so an old cached position can never pass as a fresh fix.
 */
internal class PlatformLocationSource(private val context: Context, private val update: (Location) -> Unit,
  private val problem: (String) -> Unit, restored: () -> Unit) : LocationListener {
  private val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
  private val registered = linkedSetOf<String>()
  private val availability = ProviderAvailability(registered, ::enabled, SystemClock::elapsedRealtimeNanos) { active ->
    if (active) restored() else problem("location-disabled")
  }
  fun start() {
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
      problem("location-permission"); return
    }
    val available = manager.allProviders
    // Every present provider is registered even while disabled: Android only reports enablement to
    // registered listeners, and a registration resumes delivering fixes when its provider returns.
    val candidates = buildList {
      add(LocationManager.GPS_PROVIDER)
      if (Build.VERSION.SDK_INT >= 31) add(LocationManager.FUSED_PROVIDER)
      add(LocationManager.NETWORK_PROVIDER)
    }.filter { it in available }
    for (provider in candidates) {
      try {
        manager.requestLocationUpdates(provider, 1_000L, 0f, this, Looper.getMainLooper())
        registered.add(provider)
      } catch (_: SecurityException) { stop(); problem("location-permission"); return
      } catch (error: IllegalArgumentException) { Log.w(TAG, "source register-failed ${error.javaClass.simpleName}") }
    }
    val active = availability.refresh()
    Log.i(TAG, "source providers=${registered.joinToString(",").ifEmpty { "none" }} enabled=${active.joinToString(",").ifEmpty { "none" }}")
    // Never start from a disabled provider or replay a series of cached positions as movement.
    // The normal admission policy still checks freshness and accuracy for the newest seed.
    active.mapNotNull { provider ->
      try { manager.getLastKnownLocation(provider) } catch (_: SecurityException) { null }
      catch (_: IllegalArgumentException) { null }
    }.filter { availability.accepts(it.provider, it.elapsedRealtimeNanos) && it.hasAccuracy() && it.accuracy.isFinite() && it.accuracy > 0 &&
      NavigationGeometry.valid(it.latitude, it.longitude) && it.elapsedRealtimeNanos <= SystemClock.elapsedRealtimeNanos()
    }.maxWithOrNull(compareBy<Location> { it.elapsedRealtimeNanos }.thenByDescending { it.accuracy })?.let(update)
  }
  fun stop() {
    registered.clear()
    try { manager.removeUpdates(this) } catch (_: SecurityException) { /* Permission revoked. */ }
  }
  private fun enabled(provider: String) = try { manager.isProviderEnabled(provider) }
    catch (_: IllegalArgumentException) { false } catch (_: SecurityException) { false }
  override fun onLocationChanged(location: Location) {
    if (availability.accepts(location.provider, location.elapsedRealtimeNanos)) update(location)
  }
  override fun onProviderDisabled(provider: String) {
    if (provider !in registered) return
    Log.i(TAG, "source disabled provider=$provider")
    availability.refresh(provider)
  }
  override fun onProviderEnabled(provider: String) {
    if (provider !in registered) return
    Log.i(TAG, "source enabled provider=$provider")
    availability.refresh(provider)
  }
  @Deprecated("Legacy Android callback")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
  companion object {
    const val TAG = "AvoidNav"
    fun available(context: Context): Boolean {
      val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
      return runCatching {
        (Build.VERSION.SDK_INT < 28 || manager.isLocationEnabled) &&
          manager.getProviders(true).any { it == LocationManager.GPS_PROVIDER || it == LocationManager.NETWORK_PROVIDER ||
            (Build.VERSION.SDK_INT >= 31 && it == LocationManager.FUSED_PROVIDER) }
      }.getOrDefault(false)
    }
  }
}
