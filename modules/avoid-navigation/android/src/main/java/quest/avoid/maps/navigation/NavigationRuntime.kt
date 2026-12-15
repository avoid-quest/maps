package quest.avoid.maps.navigation

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import java.util.UUID
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import uniffi.ferrostar.TripState

/**
 * Main-thread session owner. React can disappear while this service-owned session continues.
 * Every state transition is logged under the fixed `AvoidNav` tag with codes only: no coordinates,
 * destinations, itinerary contents or raw native messages.
 */
internal class NavigationRuntime private constructor(private val context: Context) {
  val road = RoadRequestCoordinator(context)
  private val store = SessionStore(context)
  private val lifetime = NavigationLifetime()
  private val generation get() = lifetime.epoch
  private var revision = System.currentTimeMillis()
  private var routeSequence = 0L
  private var publishedRouteRevision: Any? = null
  private var fields = mutableMapOf<String, Any?>("sessionId" to null, "status" to "idle", "mode" to null,
    "voice" to "unavailable", "canRetry" to false)
  private val listeners = java.util.concurrent.CopyOnWriteArraySet<(Map<String, Any?>) -> Unit>()
  private var scope: CoroutineScope? = null
  private var service: NavigationService? = null
  private var pendingServiceId: String? = null
  private var source: PlatformLocationSource? = null
  private var speech: NavigationSpeech? = null
  private var engine: FerrostarNavigationEngine? = null
  private var routeJob: Job? = null
  private val recovery = NavigationRecovery()
  private var admission: FixAdmission<Location>? = null
  private var fixPolicy: ModeFixPolicy = RoadGuidancePolicy.fix("walk")
  /** Latest accepted position (the road filter's estimate in road modes); rejected fixes never replace it. */
  private var latestFix: Location? = null
  /** Road modes: where the traveller most probably is, between admitted fixes and the core. */
  private var positionFilter: PositionFilter? = null
  /** GPS preference: a network or other non-satellite fix is ignored while satellite fixes flow. */
  private val providers = ProviderPreference()
  /** Implausible jumps between raw fixes; never judged against the filter's estimate. */
  private var jumps = JumpGuard(fixPolicy.maximumPlausibleSpeed.toDouble())
  private var autoRouteRequested = false
  private var target: Point? = null
  private var mode = "walk"
  private var transitEngine: TransitJourneyEngine? = null
  private var transitPlan: Map<String, Any?>? = null
  private var transitOrigin: Point? = null
  private val progress = RoadProgressPolicy()
  /** A location problem reported while a route request is in flight, applied when the route installs. */
  private var deferredLocationProblem: String? = null
  private val reroutes = RerouteBudget()
  private var loggedState: String? = null
  private var loggedFix: String? = null
  private var loggedFixAt = 0L
  private var publishedFixMetaAt = 0L

  init { store.read()?.let {
    fields["sessionId"] = it["sessionId"]; fields["mode"] = it["mode"]; fields["destination"] = it["destination"]
    fields["status"] = "interrupted"; fields["canRetry"] = true
    if (it["manualTransit"] == true) fields["manualTransit"] = true
  } }
  fun snapshot(): Map<String, Any?> = fields.filter { (key, value) -> value != null || key == "sessionId" || key == "mode" } +
    mapOf("revision" to revision, "notificationGranted" to notificationsGranted(), "locationUsable" to (admission?.current(SystemClock.elapsedRealtime()) == true))
  fun observe(listener: (Map<String, Any?>) -> Unit) { listeners.add(listener); listener(snapshot()) }
  fun unobserve(listener: (Map<String, Any?>) -> Unit) { listeners.remove(listener) }
  private fun publish() {
    revision++
    val current = snapshot()
    logTransition(current)
    val routeRevision = current["routeRevision"]
    val event = if (routeRevision != null && routeRevision == publishedRouteRevision) current - "route" else current
    publishedRouteRevision = routeRevision
    listeners.toList().forEach { it(event) }
  }
  private fun logTransition(current: Map<String, Any?>) {
    val state = "status=${current["status"]} problem=${current["problem"] ?: "none"} mode=${current["mode"] ?: "none"}" +
      " walkingAway=${current["walkingAway"] == true} usable=${current["locationUsable"]} timedOut=${current["startTimedOut"] == true}" +
      " reducedStart=${current["reducedAccuracyStartMeters"] != null} reducedPrecision=${current["reducedPrecisionMeters"] != null} retry=${current["canRetry"]}"
    if (state == loggedState) return
    loggedState = state
    if (current["status"] == "error" || current["problem"] != null) Log.w(TAG, "state $state") else Log.i(TAG, "state $state")
  }
  private fun notificationsGranted(): Boolean {
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    return manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 26 || manager.getNotificationChannel(NavigationService.CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
  }
  private fun fineLocation() = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

  suspend fun start(destination: Point, travelMode: String): Map<String, Any?> = startSession(destination, travelMode)

  suspend fun startTransit(plan: Map<String, Any?>, origin: Point, destination: Point): Map<String, Any?> =
    startSession(destination, "transit", plan, origin)

  private suspend fun startSession(destination: Point, travelMode: String,
    plan: Map<String, Any?>? = null, origin: Point? = null, resume: TransitCheckpoint? = null,
    resumeManual: Boolean = false): Map<String, Any?> {
    if (!destination.valid() || travelMode !in setOf("walk", "bicycle", "car", "transit") ||
        (travelMode == "transit" && (plan == null || origin == null))) throw NavigationFailure("invalid")
    val fine = fineLocation()
    if (!fine && travelMode != "transit") { Log.w(TAG, "start rejected location-permission"); throw NavigationFailure("location-permission") }
    val manual = travelMode == "transit" && (resumeManual || !fine || !PlatformLocationSource.available(context))
    // Replace the previous session atomically from the UI's perspective. No transient stopped
    // event between tapping Riprendi and restoring the rider's last confirmed transfer.
    cleanup(clearCheckpoint = true)
    val id = UUID.randomUUID().toString()
    target = destination; mode = travelMode; transitPlan = plan; transitOrigin = origin
    fixPolicy = RoadGuidancePolicy.fix(travelMode)
    positionFilter = if (travelMode == "transit") null else PositionFilter.forMode(travelMode)
    jumps = JumpGuard(fixPolicy.maximumPlausibleSpeed.toDouble())
    Log.i(TAG, "session start mode=$travelMode notifications=${notificationsGranted()}")
    fields = mutableMapOf("sessionId" to id, "status" to "waiting-for-fix", "destination" to destination.bridge(),
      "mode" to mode, "voice" to "initializing", "canRetry" to false,
      "requiredAccuracyMeters" to if (travelMode == "transit") null else fixPolicy.startAccuracyMeters)
    if (manual) { fields["manualTransit"] = true; fields["voice"] = "unavailable" }
    val preparing = generation
    try {
      // Validate before persisting or starting any Android work. An unusable itinerary cannot
      // recover from a location update, and must never reappear as resumable after a restart.
      if (plan != null) {
        val journey = try {
          kotlinx.coroutines.withContext(Dispatchers.Default) { TransitJourneyEngine(plan, resume = resume) }
        } catch (_: IllegalArgumentException) {
          if (preparing == generation) {
            Log.w(TAG, "transit admission rejected")
            cleanup(clearCheckpoint = true)
            fields = mutableMapOf("sessionId" to id, "mode" to "transit", "destination" to destination.bridge(),
              "status" to "error", "problem" to "transit-replan-needed", "voice" to "unavailable", "canRetry" to false)
            publish()
          }
          return snapshot()
        }
        if (preparing != generation) return snapshot()
        transitEngine = journey
      }
      store.save(id, destination, mode, plan, origin, manual, resume)
    } catch (error: Exception) {
      if (preparing == generation) {
        Log.e(TAG, "checkpoint failed ${error.javaClass.name}")
        failAndStop("native-error")
      }
      return snapshot()
    }
    // Stop or another Start may have won while the checkpoint was being written.
    if (preparing != generation) return snapshot()
    if (manual) {
      // App-only itinerary. Never start a location service, request fixes or initialize speech.
      showTransit()
      return snapshot()
    }
    return startPositioning(id)
  }

  private suspend fun startPositioning(id: String): Map<String, Any?> {
    val starting = lifetime.begin()
    val token = starting.epoch
    pendingServiceId = id
    publish()
    try {
      val intent = Intent(context, NavigationService::class.java).setAction(NavigationService.START).putExtra("sessionId", id)
      ContextCompat.startForegroundService(context, intent)
      withTimeout(5_000) { starting.promoted.await() }
    } catch (error: Exception) {
      if (token == generation) { Log.e(TAG, "service start failed ${error.javaClass.name}"); failAndStop("service-unavailable") }
    }
    return snapshot()
  }

  fun ownsService(owner: NavigationService) = service === owner
  // A queued service launch may belong to a superseded Start. Only the latest explicit Start wins.
  fun pendingServiceSession(): String? = if (scope == null) pendingServiceId else null

  fun serviceStartFailed(id: String?) {
    if (id != null && id == pendingServiceId) failAndStop("service-unavailable")
  }

  /** Returns false when this start belongs to a superseded or stopped session. */
  fun serviceStarted(owner: NavigationService, id: String?): Boolean {
    if (id == null || id != pendingServiceId || scope != null) return false
    pendingServiceId = null
    service = owner
    return try { initializeSession(); true } catch (error: Exception) {
      // Never let session setup escape onStartCommand: release everything and report the failure.
      Log.e(TAG, "service init failed ${error.javaClass.name}")
      failAndStop("service-unavailable")
      false
    }
  }

  private fun initializeSession() {
    val token = generation
    scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val muted = fields["voice"] == "muted"
    speech = NavigationSpeech(context) { voice -> if (generation == token) { fields["voice"] = voice; publish() } }
    if (muted) speech?.mute(true)
    val now = SystemClock.elapsedRealtime()
    admission = FixAdmission(fixPolicy, now, startedImmediately = mode == "transit")
    if (mode != "transit") markWaiting(now)
    Log.i(TAG, "service promoted mode=$mode")
    if (mode == "transit") showTransit()
    source = PlatformLocationSource(context, { fix -> if (generation == token) onFix(fix) },
      { problem -> if (generation == token) sourceProblem(problem) },
      { if (generation == token) sourceRestored() })
    source?.start()
    scope?.launch {
      while (true) {
        delay(1_000)
        if (generation != token) break
        tick()
      }
    }
    lifetime.promote(token)
  }

  fun serviceDestroyed(owner: NavigationService) {
    if (service !== owner) return
    Log.w(TAG, "service destroyed while active")
    cleanup(clearCheckpoint = false)
    fields = mutableMapOf<String, Any?>("sessionId" to fields["sessionId"], "mode" to fields["mode"],
      "destination" to fields["destination"], "status" to "interrupted", "voice" to "unavailable", "canRetry" to true)
    publish()
  }

  fun stop(sessionId: String?): Map<String, Any?> {
    if (sessionId != null && sessionId != fields["sessionId"]) return snapshot()
    val id = fields["sessionId"]
    if (scope != null || pendingServiceId != null) Log.i(TAG, "session stop")
    cleanup(clearCheckpoint = true)
    fields = mutableMapOf("sessionId" to id, "status" to if (id == null) "idle" else "stopped", "mode" to null,
      "voice" to "unavailable", "canRetry" to false)
    publish(); return snapshot()
  }

  suspend fun retry(id: String): Map<String, Any?> {
    if (id != fields["sessionId"]) return snapshot()
    if (fields["status"] == "interrupted") {
      Log.i(TAG, "retry resume")
      @Suppress("UNCHECKED_CAST")
      val destination = Point.from(fields["destination"] as Map<String, Any?>)
      if (fields["mode"] == "transit") {
        val saved = store.read() ?: throw NavigationFailure("invalid")
        @Suppress("UNCHECKED_CAST")
        val plan = saved["transitPlan"] as? Map<String, Any?> ?: throw NavigationFailure("invalid")
        @Suppress("UNCHECKED_CAST")
        val origin = Point.from(saved["origin"] as? Map<String, Any?> ?: throw NavigationFailure("invalid"))
        return startSession(destination, "transit", plan, origin, saved["progress"] as? TransitCheckpoint,
          resumeManual = saved["manualTransit"] == true)
      }
      return start(destination, fields["mode"] as String)
    }
    if (mode == "transit" || fields["canRetry"] != true) return snapshot()
    if (recovery.roadRetryRequired) {
      if (!fineLocation()) throw NavigationFailure("location-permission")
      // Retry has passed the same foreground and permission gates as Start. Keep the trip,
      // its route preview, mute choice and reroute budget, but acquire a new start-quality fix.
      recovery.requestRoadRetry(hasRoute = false, offRoute = false)
      fields = mutableMapOf("sessionId" to id, "mode" to mode, "destination" to fields["destination"],
        "route" to fields["route"], "routeRevision" to fields["routeRevision"],
        "status" to "waiting-for-fix", "canRetry" to false, "requiredAccuracyMeters" to fixPolicy.startAccuracyMeters,
        "voice" to if (fields["voice"] == "muted") "muted" else "initializing")
      return startPositioning(id)
    }
    val gate = admission ?: return snapshot()
    Log.i(TAG, "retry explicit engine=${engine != null} routing=${routeJob?.isActive == true}")
    if (routeJob?.isActive == true) return snapshot()
    // An explicit Retry is the only way, besides the bounded reroute budget, to request another route.
    val fresh = latestFix?.takeIf { gate.current(SystemClock.elapsedRealtime()) && fixAge(it) in 0..fixPolicy.maximumFixAgeMillis }
    if (fields["projectionUncertain"] == true) {
      // Recheck the match at tap time. Do not enqueue a future request on GPS loss.
      if (fresh != null && progress.canRecalculate) requestRoute(fresh, replacing = true)
      return snapshot()
    }
    if (autoRouteRequested) recovery.requestRoadRetry(hasRoute = engine != null, offRoute = progress.offRoute)
    if (recovery.manualRoutePending && fresh != null) {
      requestRoute(fresh, engine != null); return snapshot()
    }
    val now = SystemClock.elapsedRealtime()
    if (engine == null) {
      gate.restartWaiting(now); markWaiting(now)
      fields["status"] = "waiting-for-fix"; fields.remove("problem"); fields["canRetry"] = false
      fields["requiredAccuracyMeters"] = fixPolicy.startAccuracyMeters
    } else {
      fields["status"] = "location-degraded"; fields["canRetry"] = true
      if (fields["problem"] == null) fields["problem"] = "location-stale"
    }
    clearDeparture()
    source?.stop(); publish(); source?.start()
    return snapshot()
  }
  fun setMuted(id: String, muted: Boolean): Map<String, Any?> {
    if (id == fields["sessionId"]) speech?.mute(muted)
    return snapshot()
  }

  private fun markWaiting(nowElapsed: Long) {
    fields["waitingSinceMs"] = System.currentTimeMillis() - (SystemClock.elapsedRealtime() - nowElapsed)
    fields.remove("startTimedOut"); fields.remove("bestRejectedAccuracyMeters")
  }
  private val waitingForStart get() = admission?.started == false && engine == null && transitEngine == null

  private fun tick() {
    if (!fineLocation()) { if (fields["problem"] != "location-permission") { source?.stop(); sourceProblem("location-permission") }; return }
    val gate = admission ?: return
    if (fields["walkingAway"] == true && latestFix?.let { fixAge(it) in 0..WalkingDeparture.MAX_GAP_MS } != true) {
      clearDeparture()
      publish()
    }
    when (val result = gate.onTick(SystemClock.elapsedRealtime())) {
      is FixAdmission.Tick.ReducedStart<*> -> {
        @Suppress("UNCHECKED_CAST")
        val fix = (result as FixAdmission.Tick.ReducedStart<Location>).fix
        Log.i(TAG, "start reduced-accuracy acc=${result.accuracyMeters.roundToInt()} source=retained")
        jumps.admitted(fix.elapsedRealtimeNanos, fix.latitude, fix.longitude, fix.accuracy.toDouble())
        acceptFix(fix, reducedStart = true, reducedPrecision = result.accuracyMeters > fixPolicy.normalGuidanceAccuracyMeters)
      }
      is FixAdmission.Tick.StartTimeout -> {
        Log.w(TAG, "start-timeout problem=${result.problem} fixesSeen=${gate.fixesSeen} best=${result.bestRejectedAccuracyMeters?.roundToInt() ?: "none"}")
        // Settled terminal waiting: no spinner, Retry and Stop available, no flapping on later rejections.
        fields["status"] = "location-degraded"; fields["startTimedOut"] = true; fields["canRetry"] = true
        if (fields["problem"] !in setOf("location-disabled", "location-permission")) fields["problem"] = result.problem
        result.bestRejectedAccuracyMeters?.let { fields["bestRejectedAccuracyMeters"] = it.roundToInt() }
        publish()
      }
      is FixAdmission.Tick.Degraded -> { Log.w(TAG, "guidance degraded reason=no-accepted-fix"); degraded(result.problem) }
      null -> Unit
    }
  }

  private fun sourceProblem(problem: String) {
    admission?.lose()
    fields.remove("lastFixAccuracyMeters"); fields.remove("fixProvider")
    if (waitingForStart && routeJob?.isActive != true) {
      if (fields["problem"] == problem && fields["status"] == "location-degraded") return
      fields["status"] = "location-degraded"; fields["problem"] = problem; fields["canRetry"] = true
      publish(); return
    }
    degraded(problem)
  }

  /** Enabling a provider withdraws the settings instruction. Only an accepted
   * new fix can restart directions, estimates, speech or stop proximity. */
  private fun sourceRestored() {
    val gate = admission ?: return
    if (!fineLocation()) return
    if (deferredLocationProblem == "location-disabled") deferredLocationProblem = "location-stale"
    if (fields["problem"] != "location-disabled") return
    if (waitingForStart && fields["startTimedOut"] != true) {
      val now = SystemClock.elapsedRealtime()
      gate.restartWaiting(now); markWaiting(now)
      fields["status"] = "waiting-for-fix"; fields.remove("problem"); fields["canRetry"] = false
    } else {
      fields["problem"] = if (waitingForStart) "location-unavailable" else "location-stale"
    }
    publish()
  }

  private fun onFix(fix: Location) {
    val gate = admission ?: return
    if (!providers.admit(providerCode(fix.provider), fix.elapsedRealtimeNanos, fix.accuracy.toDouble())) {
      Log.i(TAG, "fix skipped provider=${providerCode(fix.provider)} reason=gps-preferred total=${providers.skipped}")
      return
    }
    val now = SystemClock.elapsedRealtime()
    val validCoordinate = NavigationGeometry.valid(fix.latitude, fix.longitude)
    // Judged against the last admitted measurement, never the filter's (possibly coasting) estimate.
    val implausible = validCoordinate && jumps.implausible(fix.elapsedRealtimeNanos, fix.latitude, fix.longitude, fix.accuracy.toDouble())
    val age = fixAge(fix)
    val startPhase = !gate.started
    // Admission drops re-delivered samples (GPS + fused) before counting anything.
    val result = gate.onFix(now, fix.elapsedRealtimeNanos, age, fix.accuracy.toDouble(), fix.hasAccuracy() && validCoordinate, fix, implausible)
    if (result.outcome == FixAdmission.Outcome.DUPLICATE) return
    if (result.outcome == FixAdmission.Outcome.ACCEPTED || result.outcome == FixAdmission.Outcome.RECOVERING) {
      jumps.admitted(fix.elapsedRealtimeNanos, fix.latitude, fix.longitude, fix.accuracy.toDouble())
    }
    logFix(fix, age, result, now, startPhase)
    // Rejected fixes expose only accuracy and provider, never coordinates. Stale cached seeds
    // are not current signal and leave the readout unchanged.
    var metaChanged = false
    if (age in 0..fixPolicy.maximumFixAgeMillis) {
      val accuracy = if (fix.hasAccuracy() && fix.accuracy.isFinite()) fix.accuracy.roundToInt() else null
      val provider = providerCode(fix.provider)
      metaChanged = fields["lastFixAccuracyMeters"] != accuracy || fields["fixProvider"] != provider
      fields["lastFixAccuracyMeters"] = accuracy; fields["fixProvider"] = provider
    }
    if (result.afterSilence) {
      if (!gate.confident) { degraded("location-stale"); return }
      progress.pause(); speech?.flush()
    }
    when (result.outcome) {
      FixAdmission.Outcome.ACCEPTED -> acceptFix(fix, result.reducedStart, result.reducedPrecision)
      FixAdmission.Outcome.DEGRADED -> degraded(result.problem ?: "location-inaccurate")
      FixAdmission.Outcome.DUPLICATE -> Unit
      FixAdmission.Outcome.RECOVERING, FixAdmission.Outcome.REJECTED -> {
        val wasAdvising = fields["walkingAway"] == true
        clearDeparture()
        if (wasAdvising || metaChanged || now - publishedFixMetaAt >= 2_000) { publishedFixMetaAt = now; publish() }
      }
    }
  }

  private fun logFix(fix: Location, age: Long, result: FixAdmission.Result, now: Long, startPhase: Boolean) {
    val outcome = result.outcome.name.lowercase() + (result.problem?.let { ":$it" } ?: "") +
      (if (result.reducedStart) ":reduced-start" else "") + (if (result.reducedPrecision) ":reduced-precision" else "")
    val key = "${providerCode(fix.provider)}|$outcome|${admission?.confident}"
    // Every non-accepted sample is logged, so hysteresis counts can be read off directly;
    // repeated identical accepted samples are summarised every 5 s.
    if (result.outcome == FixAdmission.Outcome.ACCEPTED && key == loggedFix && now - loggedFixAt < 5_000) return
    loggedFix = key; loggedFixAt = now
    val accuracy = if (fix.hasAccuracy() && fix.accuracy.isFinite()) fix.accuracy.roundToInt().toString() else "none"
    val gate = admission
    val phase = if (startPhase) "start" else "guidance"
    val limit = (if (startPhase) fixPolicy.startAccuracyMeters else fixPolicy.maximumGuidanceAccuracyMeters).roundToInt()
    val normal = (if (startPhase) fixPolicy.reducedStartAccuracyMeters else fixPolicy.normalGuidanceAccuracyMeters).roundToInt()
    // In the start phase `normal` is the reduced-start bound; in guidance it is the label threshold.
    Log.i(TAG, "fix phase=$phase provider=${providerCode(fix.provider)} acc=$accuracy limit=$limit normal=$normal ageS=${age / 1_000} " +
      "outcome=$outcome usable=${gate?.confident == true} rejectedRun=${gate?.consecutiveRejected ?: 0} seen=${gate?.fixesSeen ?: 0} dupSkipped=${gate?.duplicatesSkipped ?: 0}")
  }
  private fun providerCode(provider: String?) = when (provider) {
    LocationManager.GPS_PROVIDER -> "gps"; LocationManager.NETWORK_PROVIDER -> "network"; "fused" -> "fused"; else -> "other"
  }

  private fun acceptFix(raw: Location, reducedStart: Boolean, reducedPrecision: Boolean) {
    deferredLocationProblem = null
    val (fix, outlier) = filtered(raw)
    latestFix = Location(fix)
    fields["location"] = fixMap(fix)
    if (reducedStart) fields["reducedAccuracyStartMeters"] = fix.accuracy.roundToInt()
    // Guidance continues up to the maximum; worse-than-normal precision is labelled, not hidden.
    if (reducedPrecision) fields["reducedPrecisionMeters"] = fix.accuracy.roundToInt()
    else { fields.remove("reducedPrecisionMeters"); if (!reducedStart) fields.remove("reducedAccuracyStartMeters") }
    if (mode != "transit") fields["requiredAccuracyMeters"] = fixPolicy.maximumGuidanceAccuracyMeters
    fields.remove("startTimedOut")
    if (fields["problem"] in LOCATION_PROBLEMS) fields.remove("problem")
    if (mode == "transit") { updateTransit(fix); return }
    if (recovery.manualRoutePending) { requestRoute(fix, engine != null); return }
    if (routeJob?.isActive == true) { publish(); return }
    val activeEngine = engine
    if (activeEngine == null) {
      // One automatic start request per session. Later requests need Retry or the reroute budget.
      if (!autoRouteRequested && fields["status"] != "error") { autoRouteRequested = true; requestRoute(fix, false) }
      else publish()
      return
    }
    try { handleProgress(activeEngine.update(fix), fix, initial = false, judgeable = !outlier) } catch (error: Throwable) { engineFailed("update", error) }
  }

  /**
   * Road modes feed the core and the interface with the filter's estimate. A rejected outlier is
   * replaced by the prediction: guidance keeps moving, but the sample cannot judge deviation.
   * Speed and course are reported only when the platform supplied them, so the interface keeps
   * its own estimate otherwise. Accuracy, times and provider remain the platform's.
   */
  private fun filtered(raw: Location): Pair<Location, Boolean> {
    val filter = positionFilter ?: return raw to false
    val modern = Build.VERSION.SDK_INT >= 26
    val estimate = try {
      filter.update(PositionFilter.Sample(raw.elapsedRealtimeNanos, raw.latitude, raw.longitude, raw.accuracy.toDouble(),
        speedMps = if (raw.hasSpeed()) raw.speed.toDouble() else null,
        speedAccuracyMps = if (modern && raw.hasSpeedAccuracy()) raw.speedAccuracyMetersPerSecond.toDouble() else null,
        courseDegrees = if (raw.hasBearing()) raw.bearing.toDouble() else null,
        courseAccuracyDegrees = if (modern && raw.hasBearingAccuracy()) raw.bearingAccuracyDegrees.toDouble() else null))
    } catch (_: IllegalArgumentException) { return raw to false }
    if (estimate.outlier || estimate.reset) Log.i(TAG, "filter ${if (estimate.outlier) "outlier" else "reset"} acc=${raw.accuracy.roundToInt()} total=${filter.outlierCount}")
    val result = Location(raw)
    result.latitude = estimate.latitude; result.longitude = estimate.longitude
    if (raw.hasSpeed()) result.speed = estimate.speedMps.toFloat()
    @Suppress("DEPRECATION")
    if (raw.hasBearing()) {
      val course = estimate.courseDegrees
      if (course != null) {
        result.bearing = course.toFloat()
        if (modern) estimate.courseSigmaDegrees?.let { result.bearingAccuracyDegrees = it.toFloat().coerceAtLeast(1f) }
      } else result.removeBearing()
    }
    return result to estimate.outlier
  }

  private fun handleProgress(state: TripState, fix: Location, initial: Boolean, judgeable: Boolean = true) {
    when (state) {
      is TripState.Navigating -> {
        val snapped = state.snappedUserLocation.coordinates
        val offset = NavigationGeometry.distance(fix.latitude, fix.longitude, snapped.lat, snapped.lng)
        val result = progress.update(fixPolicy, fix.accuracy.toDouble(), offset, complete = false, toManeuver = state.progress.distanceToNextManeuver, judgeable = judgeable)
        if (result.offRoute) { handleOffRoute(fix, result.rerouteDue); return }
        // The arrival step has zero route length. A parallel street can also project onto the
        // endpoint from tens of metres away. Never show a zero countdown in either case.
        if (state.remainingSteps.size <= 2 && state.progress.distanceRemaining <= RoadGuidancePolicy.arrivalRadiusMeters.toDouble()) {
          val end = requireNotNull(engine?.route?.geometry?.lastOrNull())
          val distance = NavigationGeometry.distance(fix.latitude, fix.longitude, end.lat, end.lng)
          if (state.remainingSteps.size == 1 || distance > RoadGuidancePolicy.arrivalRadiusMeters.toDouble()) {
            showEndpointDistance(distance)
            return
          }
        }
        if (result.projectionUncertain) { holdProjection(); return }
        fields["distanceToManeuverMeters"] = state.progress.distanceToNextManeuver
        fields["distanceRemainingMeters"] = state.progress.distanceRemaining
        fields["durationRemainingSeconds"] = state.progress.durationRemaining
        val (upcoming, following) = ItalianManeuvers.upcoming(state.remainingSteps)
        if (upcoming != null) fields["instruction"] = upcoming else fields.remove("instruction")
        if (following != null) fields["nextInstruction"] = following else fields.remove("nextInstruction")
        publishGuidance(state.remainingSteps.size, snapped, Alignment.of(false, offset > RoadGuidancePolicy.maximumDeviationMeters(mode)),
          uniffi.ferrostar.GeographicCoordinate(fix.latitude, fix.longitude))
        fields["status"] = "navigating"
        fields.remove("problem"); fields["canRetry"] = false
        val active = engine
        val departure = active?.departure
        val away = departure != null && departure.update(
          fix.elapsedRealtimeNanos / 1_000_000L, fix.latitude, fix.longitude, fix.accuracy.toDouble(), snapped,
          firstStep = state.remainingSteps.size == active.route.steps.size && fixAge(fix) in 0..WalkingDeparture.MAX_GAP_MS,
          toManeuver = state.progress.distanceToNextManeuver,
          stationary = fix.preciseSpeed()?.let { it <= 0.3f } == true,
        )
        if (away) {
          fields["walkingAway"] = true
          speech?.flush()
        } else speech?.let { voice ->
          active?.prompts?.update(state.remainingSteps, state.spokenInstruction,
            state.progress.distanceToNextManeuver, fixAge(fix), voice::flush, voice::speak)
        }
        publish()
      }
      is TripState.Complete -> {
        // The core remains Complete even if the device has moved well past the route endpoint.
        // Confirm against two distinct current fixes, and keep watching for a deviation meanwhile.
        val destination = requireNotNull(engine?.route?.geometry?.lastOrNull())
        val distance = NavigationGeometry.distance(fix.latitude, fix.longitude, destination.lat, destination.lng)
        val result = progress.update(fixPolicy, fix.accuracy.toDouble(), distance, complete = true, judgeable = judgeable)
        if (result.offRoute) { handleOffRoute(fix, result.rerouteDue); return }
        if (result.arrived) { arrive("Arrivo al termine del percorso", Point(destination.lat, destination.lng)); return }
        showEndpointDistance(distance)
      }
      is TripState.Idle -> {
        Log.e(TAG, "route engine-idle initial=$initial")
        fields.remove("route"); fields.remove("routeRevision")
        pauseRoad("route-not-started")
      }
    }
  }

  private fun holdProjection() {
    clearRoadInstructions()
    speech?.flush()
    fields["status"] = "navigating"; fields.remove("problem"); fields["canRetry"] = progress.canRecalculate
    fields["projectionUncertain"] = true
    fields["alignment"] = Alignment.UNKNOWN
    publish()
  }

  private fun showEndpointDistance(distance: Double) {
    fields["status"] = "navigating"; fields.remove("problem"); fields["canRetry"] = false
    clearRoadInstructions()
    speech?.flush()
    fields["instruction"] = "Fine percorso · in linea d’aria"
    fields["distanceToManeuverMeters"] = distance
    publish()
  }

  private fun handleOffRoute(fix: Location, rerouteDue: Boolean) {
    clearRoadInstructions()
    speech?.flush()
    fields["status"] = "off-route"; fields["alignment"] = Alignment.DEVIATING
    fields["canRetry"] = true
    if (rerouteDue) {
      if (reroutes.tryAcquire(SystemClock.elapsedRealtime(), fix.latitude, fix.longitude)) {
        requestRoute(fix, true)
        return
      }
      fields["problem"] = "reroute-limit"
    }
    publish()
  }

  /** Keep the route for inspection, but never direct a person along an invalidated step. */
  private fun clearRoadInstructions() {
    clearDeparture()
    clearGuidance()
    fields.remove("instruction"); fields.remove("nextInstruction")
    fields.remove("distanceToManeuverMeters"); fields.remove("distanceRemainingMeters"); fields.remove("durationRemainingSeconds")
  }

  /** Structured maneuvers and progress for the interface; ids belong to the installed route revision. */
  private fun publishGuidance(remainingSteps: Int, snapped: uniffi.ferrostar.GeographicCoordinate?, alignment: String,
    position: uniffi.ferrostar.GeographicCoordinate? = null) {
    val active = engine ?: return
    clearGuidance()
    try {
      fields.putAll(GuidanceFields.build(routeSequence, active.index, active.route.steps, active.facts, remainingSteps, snapped, alignment, position))
    } catch (error: RuntimeException) {
      // Presentation data must never stop guidance; the text instructions remain.
      Log.w(TAG, "guidance fields failed ${error.javaClass.name}")
    }
  }
  private fun clearGuidance() { GUIDANCE_KEYS.forEach { fields.remove(it) } }
  private fun clearDeparture() {
    engine?.departure?.reset()
    fields.remove("walkingAway")
  }

  private fun arrive(instruction: String, routeEnd: Point?) {
    val destinationDistance = routeEnd?.let { end -> target?.let { selected ->
      FloatArray(1).also { Location.distanceBetween(end.latitude, end.longitude, selected.latitude, selected.longitude, it) }[0].toDouble()
    } }
    cleanup(clearCheckpoint = true)
    // Keep only the selected destination and the planned road end for the
    // arrival screen. Neither is a GPS fix. Stop clears this in-memory view.
    fields = mutableMapOf("sessionId" to fields["sessionId"], "status" to "arrived", "mode" to mode,
      "voice" to "unavailable", "canRetry" to false, "instruction" to instruction,
      "destination" to fields["destination"], "routeEnd" to routeEnd?.bridge(),
      "destinationDistanceMeters" to destinationDistance)
    publish()
  }

  suspend fun confirmTransit(id: String, action: String): Map<String, Any?> {
    if (id != fields["sessionId"] || mode != "transit") return snapshot()
    // Only a successful explicit transition updates the checkpoint. GPS never writes progress.
    val journey = transitEngine ?: return snapshot()
    val previous = journey.checkpoint()
    val update = journey.confirm(action)
    val next = journey.checkpoint()
    if (next == previous) return snapshot()
    Log.i(TAG, "transit confirm action=$action")
    if (action == "undo") speech?.flush()
    // Show the transition immediately. The store serializes off the UI thread and fences Stop.
    applyTransit(update)
    if (next != null) {
      try {
        store.save(id, requireNotNull(target), mode, transitPlan, transitOrigin, fields["manualTransit"] == true, next)
      } catch (error: Exception) {
        Log.w(TAG, "transit checkpoint failed ${error.javaClass.name}")
      }
    }
    return snapshot()
  }

  /** Manual and GPS-assisted journeys both show the confirmed step without waiting for a fix. */
  private fun showTransit() {
    val plan = requireNotNull(transitPlan)
    val journey = requireNotNull(transitEngine)
    val fetchedAt = (plan["fetchedAt"] as? Number)?.toLong() ?: 0
    val wallNow = System.currentTimeMillis()
    Log.i(TAG, "transit admitted ageMin=${(wallNow - fetchedAt) / 60_000} expired=${journey.journeyArrivalAt < wallNow - 60_000}" +
      " missed=${journey.nextBoardingAt()?.let { it < wallNow - 60_000 } ?: false}")
    fields["routeRevision"] = ++routeSequence
    fields["route"] = mapOf("geometry" to (plan["geometry"] ?: emptyList<Any>()), "source" to plan["source"],
      "fetchedAt" to fetchedAt, "transitLegs" to plan["legs"])
    applyTransit(journey.snapshot())
  }

  private fun updateTransit(fix: Location) {
    transitEngine?.onLocation(fix.latitude, fix.longitude, fix.accuracy.toDouble())?.let { applyTransit(it) } ?: publish()
  }
  private fun applyTransit(update: TransitUpdate) {
    fields.putAll(update.fields)
    // GPS only drives advisory proximity; following continues with or without a usable fix.
    fields["status"] = "navigating"
    if (fields["problem"] in LOCATION_PROBLEMS && admission?.confident == true) fields.remove("problem")
    fields["canRetry"] = false
    update.announcement?.let { speech?.speak(it) }
    if (update.completed) {
      Log.i(TAG, "transit complete")
      cleanup(clearCheckpoint = true)
      fields = mutableMapOf("sessionId" to fields["sessionId"], "status" to "arrived", "mode" to "transit",
        "destination" to fields["destination"],
        "voice" to "unavailable", "canRetry" to false, "instruction" to "Arrivo a destinazione")
    }
    publish()
  }

  private fun requestRoute(fix: Location, replacing: Boolean) {
    if (routeJob?.isActive == true) return
    val sessionScope = scope ?: return
    val destination = target ?: return
    val token = generation
    recovery.routeRequested()
    clearRoadInstructions()
    Log.i(TAG, "route request replacing=$replacing")
    fields["status"] = if (replacing) "rerouting" else "routing"
    fields.remove("problem"); fields["canRetry"] = false; speech?.flush(); publish()
    routeJob = sessionScope.launch {
      val response = try {
        road.request("session:$token:${UUID.randomUUID()}", Point(fix.latitude, fix.longitude), destination, mode)
      } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled
      } catch (failure: NavigationFailure) {
        if (generation == token) routeFailed(failure.reason); return@launch
      } catch (error: Throwable) {
        if (generation == token) { Log.e(TAG, "route request failed ${error.javaClass.name}"); routeFailed("network") }; return@launch
      }
      if (generation != token) return@launch
      // Never discard a successful route because of a transient rejected fix. Use the latest
      // accepted fix when fresh; otherwise install guidance with a degraded-location status.
      val latest = latestFix ?: fix
      val next = try { FerrostarNavigationEngine(response.responseJson, mode, latest) }
      catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
      catch (failure: NavigationFailure) { if (generation == token) routeFailed(failure.reason); return@launch }
      catch (error: Throwable) { if (generation == token) engineFailed("create", error); return@launch }
      if (generation != token) { next.close(); return@launch }
      engine?.close(); engine = next; progress.reset()
      val fresh = admission?.current(SystemClock.elapsedRealtime()) == true && fixAge(latest) in 0..fixPolicy.maximumFixAgeMillis
      Log.i(TAG, "route installed fresh=$fresh steps=${next.route.steps.size}")
      fields["routeRevision"] = ++routeSequence
      clearGuidance()
      fields["route"] = mapOf("geometry" to next.route.geometry.map { Point(it.lat, it.lng).bridge() },
        "source" to "FOSSGIS / OpenStreetMap", "fetchedAt" to response.fetchedAt)
      if (!fresh) {
        fields["status"] = "location-degraded"; fields["canRetry"] = true
        fields["problem"] = deferredLocationProblem
          ?: "location-stale"
        deferredLocationProblem = null
        publish(); return@launch
      }
      try { handleProgress(next.update(latest), latest, initial = true) } catch (error: Throwable) { engineFailed("update", error) }
    }
  }

  private fun routeFailed(reason: String) {
    val problem = when (reason) {
      "rate-limit" -> "rate-limit"; "invalid" -> "route-invalid"; "timeout" -> "route-timeout"
      "network" -> "route-network"; else -> "route-unavailable"
    }
    Log.w(TAG, "route failed problem=$problem")
    pauseRoad(problem)
  }
  /** Nothing in a provider error can progress until an explicit Retry. Release the service and
   * stop collecting positions even if the notification was denied or the UI is in the background. */
  private fun pauseRoad(problem: String) {
    releasePositioning()
    clearRoadInstructions()
    recovery.roadFailed()
    fields["status"] = "error"; fields["problem"] = problem
    if (fields["voice"] != "muted") fields["voice"] = "unavailable"
    fields["canRetry"] = true
    publish()
  }
  private fun engineFailed(stage: String, error: Throwable) {
    // Class name only: native messages can contain request or route content.
    Log.e(TAG, "engine $stage failed ${error.javaClass.name}")
    failAndStop("engine-unavailable")
  }
  /** Admission has recorded the loss already. Keep any first recovering sample it holds. */
  private fun degraded(problem: String) {
    clearDeparture()
    fields.remove("projectionUncertain")
    fields.remove("distanceToManeuverMeters"); fields.remove("durationRemainingSeconds"); fields.remove("distanceRemainingMeters")
    fields.remove("nextInstruction"); fields.remove("followingManeuver")
    progress.pause(); speech?.flush()
    if (mode == "transit") {
      transitEngine?.positionLost()?.let { fields.putAll(it.fields) }
      fields["problem"] = problem
      publish(); return
    }
    if (routeJob?.isActive == true) {
      // The route response decides the status; keep the real cause for it (e.g. location-disabled).
      deferredLocationProblem = problem; publish(); return
    }
    fields["status"] = "location-degraded"
    fields["problem"] = problem; fields["canRetry"] = true
    publish()
  }
  private fun failAndStop(problem: String) {
    cleanup(clearCheckpoint = true)
    fields = mutableMapOf("sessionId" to fields["sessionId"], "status" to "error", "mode" to null,
      "voice" to "unavailable", "canRetry" to false, "problem" to problem)
    publish()
  }
  private fun cleanup(clearCheckpoint: Boolean) {
    releasePositioning()
    if (clearCheckpoint) runCatching { store.clear() }
    transitEngine = null; transitPlan = null; transitOrigin = null
    target = null; autoRouteRequested = false; recovery.clear(); reroutes.reset()
  }
  private fun releasePositioning() {
    lifetime.invalidate()
    scope?.cancel(); scope = null; routeJob = null; pendingServiceId = null
    runCatching { source?.stop() }; source = null
    runCatching { speech?.close() }; speech = null
    runCatching { engine?.close() }; engine = null
    admission = null; latestFix = null; progress.reset(); deferredLocationProblem = null
    positionFilter?.reset(); providers.reset(); jumps.reset()
    val old = service; service = null; old?.finish()
  }
  private fun fixAge(fix: Location) = (SystemClock.elapsedRealtimeNanos() - fix.elapsedRealtimeNanos) / 1_000_000L
  private fun fixMap(fix: Location): Map<String, Any> = mutableMapOf<String, Any>("latitude" to fix.latitude,
    "longitude" to fix.longitude, "accuracyMeters" to fix.accuracy.toDouble(), "timestamp" to fix.time).apply {
      if (fix.hasBearing() && fix.bearing.isFinite() && fix.hasSpeed() && fix.speed.isFinite() && fix.speed >= 1f) put("bearing", fix.bearing.toDouble())
      val modern = Build.VERSION.SDK_INT >= 26
      putAll(FixKinematics.fields(
        speed = if (fix.hasSpeed()) fix.speed else null,
        speedAccuracy = if (modern && fix.hasSpeedAccuracy()) fix.speedAccuracyMetersPerSecond else null,
        course = if (fix.hasBearing()) fix.bearing else null,
        courseAccuracy = if (modern && fix.hasBearingAccuracy()) fix.bearingAccuracyDegrees else null,
        elapsedRealtimeNanos = fix.elapsedRealtimeNanos,
      ))
    }
  companion object {
    const val TAG = "AvoidNav"
    private val GUIDANCE_KEYS = listOf("walkingAway", "projectionUncertain", "upcomingManeuver", "followingManeuver", "routeProgress", "snappedLocation", "alignment")
    private val LOCATION_PROBLEMS = setOf("location-permission", "location-disabled", "location-stale", "location-inaccurate", "location-unavailable")
    @Volatile private var instance: NavigationRuntime? = null
    fun get(context: Context): NavigationRuntime = instance ?: synchronized(this) {
      instance ?: NavigationRuntime(context.applicationContext).also { instance = it }
    }
  }
}
