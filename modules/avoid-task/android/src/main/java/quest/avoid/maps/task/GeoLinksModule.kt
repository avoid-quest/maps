package quest.avoid.maps.task

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** One short-lived delivery, independent of the launcher intent and saved task. */
internal class GeoInbox {
  private var pending: String? = null
  private var received = 0L

  @Synchronized fun offer(uri: String?, recreated: Boolean, flags: Int, now: Long): Boolean {
    if (recreated || flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0 ||
      uri == null || !uri.startsWith("geo:")) return false
    // Let the foreground UI explain invalid input without retaining a large payload.
    pending = if (uri.length <= 1024) uri else ""
    received = now
    return true
  }

  @Synchronized fun take(now: Long): String? {
    val value = pending
    pending = null
    return value?.takeIf { now - received in 0L..30_000L }
  }
}

private val inbox = GeoInbox()

/** Never forward the sender's Intent, extras or URI to the React activity. */
class GeoActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    try {
      if (intent.action != Intent.ACTION_VIEW) return
      val launcher = packageManager.getLaunchIntentForPackage(packageName) ?: return
      if (inbox.offer(intent.dataString, savedInstanceState != null, intent.flags, SystemClock.elapsedRealtime())) {
        startActivity(launcher)
      }
    } finally {
      finish()
    }
  }
}

class GeoLinksModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AvoidGeoLinks")
    Events("onResume")
    // An immediate pause/resume can be batched into one React commit.
    OnActivityEntersForeground { sendEvent("onResume") }
    Function("take") { inbox.take(SystemClock.elapsedRealtime()) }
    AsyncFunction("openElsewhere") { value: String ->
      val activity = requireNotNull(appContext.currentActivity)
      require(value.startsWith("geo:"))
      val view = Intent(Intent.ACTION_VIEW, Uri.parse(value))
      @Suppress("DEPRECATION")
      val handlers = activity.packageManager.queryIntentActivities(view, PackageManager.MATCH_DEFAULT_ONLY)
      check(handlers.any { it.activityInfo.exported && it.activityInfo.packageName != activity.packageName })
      val self = ComponentName(activity, GeoActivity::class.java)
      activity.startActivity(Intent.createChooser(view, "Apri con")
        .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(self)))
    }
  }
}
