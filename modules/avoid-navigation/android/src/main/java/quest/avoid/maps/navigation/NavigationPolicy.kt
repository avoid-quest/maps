package quest.avoid.maps.navigation

import kotlin.math.*

/** Policies consume monotonic elapsed time, never the wall clock. */
class RerouteBudget {
  private data class Attempt(val at: Long, val latitude: Double, val longitude: Double)
  private val attempts = ArrayDeque<Attempt>()
  private var last: Attempt? = null

  @Synchronized
  fun tryAcquire(nowMs: Long, latitude: Double, longitude: Double): Boolean {
    if (nowMs < 0 || !NavigationGeometry.valid(latitude, longitude)) return false
    val previous = last
    if (previous != null && (nowMs < previous.at || nowMs - previous.at < 30_000 ||
        NavigationGeometry.distance(previous.latitude, previous.longitude, latitude, longitude) < 25)) return false
    while (attempts.isNotEmpty() && nowMs - attempts.first().at >= 300_000) attempts.removeFirst()
    if (attempts.size >= 3) return false
    val attempt = Attempt(nowMs, latitude, longitude)
    attempts.addLast(attempt)
    last = attempt
    return true
  }

  @Synchronized
  fun reset() { attempts.clear(); last = null }
}

object FixPolicy {
  fun problem(ageMs: Long, accuracyMeters: Double, hasAccuracy: Boolean, accuracyLimitMeters: Double,
    maximumAgeMs: Long = RoadGuidancePolicy.maximumFixAgeMillis): String? = when {
    ageMs < 0 || ageMs > maximumAgeMs -> "location-stale"
    !hasAccuracy || !accuracyMeters.isFinite() || accuracyMeters <= 0 || accuracyMeters > accuracyLimitMeters -> "location-inaccurate"
    else -> null
  }
}

/**
 * Start watchdog and guidance hysteresis for one session. Pure and clock-injected so the JVM tests
 * cover the same transitions the device runs. [T] is the platform fix retained for a reduced start.
 */
class FixAdmission<T>(private val policy: ModeFixPolicy, nowMs: Long, startedImmediately: Boolean = false) {
  enum class Outcome { ACCEPTED, RECOVERING, REJECTED, DEGRADED, DUPLICATE }
  /** [reducedPrecision]: accepted, but worse than the mode's normal guidance accuracy; shown, never hidden. */
  data class Result(val outcome: Outcome, val problem: String? = null, val reducedStart: Boolean = false,
    val reducedPrecision: Boolean = false, val afterSilence: Boolean = false)
  sealed interface Tick {
    /** Reduced start from the retained best fix. */
    data class ReducedStart<T>(val fix: T, val accuracyMeters: Double) : Tick
    /** Settled terminal waiting state; emitted once per wait. */
    data class StartTimeout(val problem: String, val bestRejectedAccuracyMeters: Double?) : Tick
    data class Degraded(val problem: String) : Tick
  }
  private data class Candidate<T>(val fix: T, val accuracy: Double, val sampledAtMs: Long)

  var started = startedImmediately; private set
  /** Only an accepted guidance-quality fix makes the position usable. */
  var confident = false; private set
  /** A request can finish before a delayed main-thread watchdog gets a turn. */
  fun current(nowMs: Long) = confident && !expired(nowMs)
  var waitingSinceMs = nowMs; private set
  /** Distinct fresh samples seen during the current start wait. */
  var fixesSeen = 0; private set
  var duplicatesSkipped = 0; private set
  var bestRejectedAccuracyMeters: Double? = null; private set
  var startTimedOut = false; private set
  // Temporary candidates only during the initial wait, ordered by sample time and accuracy.
  // An older, more accurate seed can expire before the next timer callback.
  private val candidates = ArrayDeque<Candidate<T>>()
  /** Consecutive distinct rejected guidance samples (diagnostics). */
  var consecutiveRejected = 0; private set
  private var consecutiveAccepted = 0
  private var confidenceUntilMs: Long? = null
  private var lastSampleNanos: Long? = null
  private var lastSampleAccuracy = Double.NaN
  private var lastSampleUsable = false

  /**
   * [sampleElapsedNanos] is the fix's own monotonic sample time. Samples within the duplicate window
   * of the previous one (GPS and fused re-delivering one measurement) or older than it count once:
   * they can neither inflate counts, degrade nor complete recovery. The one exception is a strictly
   * more accurate sample replacing a rejected one in the same window (e.g. network then GPS): it is
   * evaluated, but a rejection is not counted twice.
   */
  fun onFix(nowMs: Long, sampleElapsedNanos: Long, ageMs: Long, accuracyMeters: Double, hasAccuracy: Boolean, fix: T,
    implausible: Boolean = false): Result {
    // A bad future timestamp must not suppress all subsequent real GPS samples as duplicates.
    if (ageMs < 0) return Result(Outcome.REJECTED, "location-stale")
    val previous = lastSampleNanos
    val sampleAccuracy = if (hasAccuracy && accuracyMeters.isFinite() && accuracyMeters > 0) accuracyMeters else Double.NaN
    var replacing = false
    if (previous != null && sampleElapsedNanos - previous < policy.duplicateSampleWindowMillis * 1_000_000L) {
      val better = sampleElapsedNanos >= previous && !lastSampleUsable && !sampleAccuracy.isNaN() &&
        (lastSampleAccuracy.isNaN() || sampleAccuracy < lastSampleAccuracy)
      if (!better) { duplicatesSkipped++; return Result(Outcome.DUPLICATE) }
      replacing = true
    }
    // The replacement becomes the anchor too, so a later copy of it is still recognised.
    lastSampleNanos = sampleElapsedNanos
    lastSampleAccuracy = sampleAccuracy
    // A provider callback and the watchdog share the main queue. A late watchdog must
    // not let the first post-outage fix bypass recovery or confirm a previous arrival.
    val afterSilence = confident && expired(nowMs)
    if (afterSilence) lose()
    val result = evaluate(nowMs, ageMs, accuracyMeters, hasAccuracy, fix, implausible, replacing)
    lastSampleUsable = result.outcome == Outcome.ACCEPTED || result.outcome == Outcome.RECOVERING
    return if (afterSilence) result.copy(afterSilence = true) else result
  }

  private fun evaluate(nowMs: Long, ageMs: Long, accuracyMeters: Double, hasAccuracy: Boolean, fix: T,
    implausible: Boolean, replacing: Boolean): Result {
    val fresh = ageMs in 0..policy.maximumFixAgeMillis
    if (!started) {
      if (!fresh) return Result(Outcome.REJECTED, "location-stale")
      if (!replacing) fixesSeen++
      val problem = if (implausible) "location-inaccurate" else FixPolicy.problem(ageMs, accuracyMeters, hasAccuracy, policy.startAccuracyMeters, policy.maximumFixAgeMillis)
      if (problem == null) return begin(nowMs, ageMs, reduced = false, accuracyMeters)
      // An implausible jump is not a weak signal: keep it out of the reported best accuracy.
      if (!implausible && hasAccuracy && accuracyMeters.isFinite() && accuracyMeters > 0) {
        bestRejectedAccuracyMeters = minOf(bestRejectedAccuracyMeters ?: accuracyMeters, accuracyMeters)
        if (accuracyMeters <= policy.reducedStartAccuracyMeters) {
          if (reducedStartDue(nowMs)) return begin(nowMs, ageMs, reduced = true, accuracyMeters)
          // Later fixes outlive earlier ones. No older fix of equal or worse precision
          // can be the best at the deadline, so discard it as soon as possible.
          while (candidates.isNotEmpty() && candidates.last().accuracy >= accuracyMeters) candidates.removeLast()
          val sampledAt = nowMs - ageMs
          if (sampledAt + policy.maximumFixAgeMillis >= waitingSinceMs + policy.reducedStartAfterMillis) {
            candidates.addLast(Candidate(fix, accuracyMeters, sampledAt))
          }
        }
      }
      return Result(Outcome.REJECTED, problem)
    }
    val problem = if (implausible) "location-inaccurate" else FixPolicy.problem(ageMs, accuracyMeters, hasAccuracy, policy.maximumGuidanceAccuracyMeters, policy.maximumFixAgeMillis)
    if (problem == null) {
      consecutiveRejected = 0
      if (expired(nowMs)) consecutiveAccepted = 0
      confidenceUntilMs = deadline(nowMs, ageMs)
      val reduced = accuracyMeters > policy.normalGuidanceAccuracyMeters
      if (confident) return Result(Outcome.ACCEPTED, reducedPrecision = reduced)
      consecutiveAccepted++
      if (consecutiveAccepted < policy.recoverAfterAcceptedFixes) return Result(Outcome.RECOVERING, reducedPrecision = reduced)
      confident = true; consecutiveAccepted = 0
      return Result(Outcome.ACCEPTED, reducedPrecision = reduced)
    }
    // A better replacement sample that is still rejected must not count the same moment twice.
    if (replacing) return Result(Outcome.REJECTED, problem)
    consecutiveAccepted = 0
    consecutiveRejected++
    if (confident && (consecutiveRejected >= policy.degradeAfterRejectedFixes || expired(nowMs))) {
      confident = false
      return Result(Outcome.DEGRADED, problem)
    }
    return Result(Outcome.REJECTED, problem)
  }

  fun onTick(nowMs: Long): Tick? {
    if (!started) {
      if (reducedStartDue(nowMs)) {
        while (candidates.isNotEmpty() && nowMs - candidates.first().sampledAtMs > policy.maximumFixAgeMillis) {
          candidates.removeFirst()
        }
        candidates.firstOrNull()?.let { best ->
          begin(nowMs, nowMs - best.sampledAtMs, reduced = true, best.accuracy)
          return Tick.ReducedStart(best.fix, best.accuracy)
        }
      }
      if (!startTimedOut && nowMs - waitingSinceMs >= policy.startTimeoutMillis) {
        startTimedOut = true
        // Stale seeds never count as seen: no fresh fix means the device found no position at all.
        val problem = if (fixesSeen == 0) "location-unavailable" else "location-inaccurate"
        return Tick.StartTimeout(problem, bestRejectedAccuracyMeters)
      }
      return null
    }
    if (confident && expired(nowMs)) {
      confident = false; consecutiveRejected = 0
      return Tick.Degraded("location-stale")
    }
    return null
  }

  /**
   * External loss (permission, all providers disabled). Guidance pauses until the recovery count; a
   * retained reduced-start candidate is discarded, so only a fix received after positioning returns
   * can start the session.
   */
  fun lose() { confident = false; consecutiveAccepted = 0; candidates.clear() }

  /** Explicit Retry before any start fix or route: the start wait begins again. */
  fun restartWaiting(nowMs: Long) {
    started = false; confident = false; waitingSinceMs = nowMs; fixesSeen = 0
    bestRejectedAccuracyMeters = null; startTimedOut = false; candidates.clear()
    consecutiveRejected = 0; consecutiveAccepted = 0; confidenceUntilMs = null
    // A new wait starts a new sample history: the first retry fix is evaluated and counted.
    lastSampleNanos = null; lastSampleAccuracy = Double.NaN; lastSampleUsable = false
  }

  private fun reducedStartDue(nowMs: Long) = nowMs - waitingSinceMs >= policy.reducedStartAfterMillis
  // A cached seed's remaining lifetime may be shorter than the silence watchdog.
  private fun deadline(nowMs: Long, ageMs: Long) = nowMs + minOf(policy.degradeAfterMillis, policy.maximumFixAgeMillis - ageMs + 1)
  private fun expired(nowMs: Long) = confidenceUntilMs?.let { nowMs >= it } == true
  private fun begin(nowMs: Long, ageMs: Long, reduced: Boolean, accuracyMeters: Double): Result {
    started = true; confident = true; confidenceUntilMs = deadline(nowMs, ageMs)
    consecutiveRejected = 0; consecutiveAccepted = 0; candidates.clear(); startTimedOut = false
    return Result(Outcome.ACCEPTED, reducedStart = reduced, reducedPrecision = accuracyMeters > policy.normalGuidanceAccuracyMeters)
  }
}

/**
 * Refuses a fix farther from the last admitted raw fix than the mode's top speed allows (beyond
 * 30 s nothing is judged). It compares measurements only: a filter estimate that coasted on a stale
 * velocity must never decide whether a new measurement is believable, or after an outage it would
 * reject the very fixes that could correct it.
 */
class JumpGuard(private val maximumSpeed: Double) {
  private class Fix(val nanos: Long, val latitude: Double, val longitude: Double, val accuracy: Double)
  private var last: Fix? = null

  fun implausible(nanos: Long, latitude: Double, longitude: Double, accuracyMeters: Double): Boolean {
    val previous = last ?: return false
    if (!NavigationGeometry.valid(latitude, longitude)) return false
    val seconds = (nanos - previous.nanos) / 1e9
    val accuracy = if (accuracyMeters.isFinite() && accuracyMeters > 0) accuracyMeters else 0.0
    return seconds > 0 && seconds < 30 && NavigationGeometry.distance(previous.latitude, previous.longitude, latitude, longitude) >
      maximumSpeed * seconds + previous.accuracy + accuracy
  }

  /** A fix admission accepted (including one counting towards recovery). */
  fun admitted(nanos: Long, latitude: Double, longitude: Double, accuracyMeters: Double) {
    if (!NavigationGeometry.valid(latitude, longitude)) return
    if (last?.let { nanos <= it.nanos } == true) return
    last = Fix(nanos, latitude, longitude, if (accuracyMeters.isFinite() && accuracyMeters > 0) accuracyMeters else 0.0)
  }

  fun reset() { last = null }
}

/**
 * Prefers satellite fixes. A network (Wi-Fi or cell) fix arriving between GPS samples is often tens
 * of metres away from them, and alternating the two makes the position jump every second. While a
 * GPS sample arrived within [gpsHoldMillis], another provider's fix is used only when it is clearly
 * more precise than that sample. A re-delivered copy of the GPS sample (the platform fused provider
 * reports the same sample time) passes through for admission's duplicate check. Provider codes are
 * those of the session log: gps, fused, network, other.
 */
class ProviderPreference(private val gpsHoldMillis: Long = 3_000) {
  private var lastGpsNanos: Long? = null
  private var lastGpsAccuracy = Double.NaN
  /** Non-satellite fixes skipped while satellite fixes were flowing (diagnostics). */
  var skipped = 0; private set

  fun admit(provider: String, sampleNanos: Long, accuracyMeters: Double): Boolean {
    val gps = lastGpsNanos
    if (provider == "gps") {
      if (gps == null || sampleNanos > gps) { lastGpsNanos = sampleNanos; lastGpsAccuracy = accuracyMeters }
      return true
    }
    if (gps == null || kotlin.math.abs(sampleNanos - gps) < SAME_SAMPLE_NANOS) return true
    val sinceGps = sampleNanos - gps
    if (sinceGps > gpsHoldMillis * 1_000_000L) return true
    val clearlyBetter = accuracyMeters.isFinite() && accuracyMeters > 0 && lastGpsAccuracy.isFinite() && accuracyMeters < 0.5 * lastGpsAccuracy
    if (sinceGps > 0 && clearlyBetter) return true
    skipped++
    return false
  }

  fun reset() { lastGpsNanos = null; lastGpsAccuracy = Double.NaN; skipped = 0 }

  private companion object { const val SAME_SAMPLE_NANOS = 200_000_000L }
}

/**
 * Off-route state judged only by tight fixes. Coarse fixes, and location loss followed by a coarse
 * recovery, can neither declare nor clear deviation; a new route or a tight on-route fix clears it.
 * One stray fix is not a detour: off route needs [fixesBeforeOffRoute] consecutive tight fixes
 * outside the corridor, and a reroute [fixesBeforeReroute].
 */
class DeviationLatch(private val fixesBeforeOffRoute: Int = 2, private val fixesBeforeReroute: Int = 3) {
  var offRoute = false; private set
  private var tightOffRouteFixes = 0
  /** Returns true when a reroute is due (the caller still applies the reroute budget). */
  fun update(judged: Boolean, deviation: Boolean): Boolean {
    if (!judged) return false
    tightOffRouteFixes = if (deviation) tightOffRouteFixes + 1 else 0
    offRoute = deviation && (offRoute || tightOffRouteFixes >= fixesBeforeOffRoute)
    return deviation && tightOffRouteFixes >= fixesBeforeReroute
  }
  /** Location loss pauses the count but keeps an established deviation. */
  fun pause() { tightOffRouteFixes = 0 }
  fun reset() { offRoute = false; tightOffRouteFixes = 0 }
}

/**
 * Ferrostar's deviation flag can describe the previous sample and Complete is irreversible.
 * Compare the current fix with its own snapped point, or with the route end after completion.
 * A fly-by followed by movement away must still be able to trigger the normal reroute budget.
 */
internal class RoadProgressPolicy {
  private val deviation = DeviationLatch()
  private var arrivalFixes = 0
  private var holding = false
  private var uncertainFixes = 0
  private var mismatchFixes = 0
  val offRoute get() = deviation.offRoute
  /** An explicit escape from a persistent mismatch inside the automatic reroute limit. */
  val canRecalculate get() = uncertainFixes >= 3

  data class Result(val judged: Boolean, val offRoute: Boolean, val rerouteDue: Boolean, val arrived: Boolean, val projectionUncertain: Boolean)

  /**
   * [judgeable] is false for a position the filter rejected as an outlier and replaced by its
   * prediction: it keeps progress moving but is evidence of neither deviation, a missed junction nor arrival.
   */
  fun update(policy: ModeFixPolicy, accuracy: Double, offset: Double, complete: Boolean, toManeuver: Double = Double.POSITIVE_INFINITY,
    judgeable: Boolean = true): Result {
    val judged = judgeable && offset.isFinite() && accuracy > 0 && accuracy <= policy.deviationAccuracyMeters
    val deviationLimit = RoadGuidancePolicy.maximumDeviationMeters(policy.mode)
    val rerouteDue = deviation.update(judged, offset > deviationLimit)
    if (!judgeable) { arrivalFixes = 0; return Result(false, offRoute, false, false, holding) }
    // A missed junction can pin the countdown at zero for another 45–50 m.
    // Withhold the turn when the route itself is farther away than the countdown.
    // Allow ordinary sidewalk offsets and 5 m of hysteresis before resuming.
    // Even a coarse fix outside the corridor makes the snap unsafe for prompts,
    // but only the separate tight-fix latch above may trigger a reroute.
    // One stray position at a junction must not blank the turn: withhold it from the second in a row.
    val margin = if (holding) 5.0 else 0.0
    val mismatch = !complete && !offRoute && (!offset.isFinite() || offset + margin > deviationLimit ||
      (offset + margin > maxOf(20.0, accuracy) && offset + margin > toManeuver))
    mismatchFixes = if (mismatch) mismatchFixes + 1 else 0
    holding = mismatch && (holding || !offset.isFinite() || mismatchFixes >= HOLD_AFTER_FIXES)
    uncertainFixes = if (holding && judged) uncertainFixes + 1 else 0
    val near = complete && !offRoute && accuracy > 0 && accuracy <= policy.maximumGuidanceAccuracyMeters &&
      offset <= RoadGuidancePolicy.arrivalRadiusMeters.toDouble()
    arrivalFixes = if (near) arrivalFixes + 1 else 0
    return Result(judged, offRoute, rerouteDue, arrivalFixes >= 2, holding)
  }

  fun pause() { arrivalFixes = 0; uncertainFixes = 0; deviation.pause() }
  fun reset() { pause(); deviation.reset(); holding = false; mismatchFixes = 0 }

  private companion object { const val HOLD_AFTER_FIXES = 2 }
}

/** Fences a Start/Resume command across its foreground wait: a Stop issued meanwhile wins. */
internal class StartFence {
  private val generation = java.util.concurrent.atomic.AtomicLong()
  fun invalidate() { generation.incrementAndGet() }
  /** Returns null when a Stop or a newer Start arrived while [wait] was suspended. */
  suspend fun <R> run(wait: suspend () -> Unit, start: suspend () -> R): R? {
    val token = generation.incrementAndGet()
    wait()
    if (token != generation.get()) return null
    return start()
  }
}

internal object NavigationGeometry {
  fun valid(latitude: Double, longitude: Double) = latitude.isFinite() && longitude.isFinite() &&
    latitude in -90.0..90.0 && longitude in -180.0..180.0

  fun distance(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
    val latDelta = Math.toRadians(lat2 - lat1)
    val lonDelta = Math.toRadians(lon2 - lon1)
    val a = sin(latDelta / 2).pow(2) + cos(Math.toRadians(lat1)) *
      cos(Math.toRadians(lat2)) * sin(lonDelta / 2).pow(2)
    return 6_371_000 * 2 * asin(sqrt(a.coerceIn(0.0, 1.0)))
  }
}
