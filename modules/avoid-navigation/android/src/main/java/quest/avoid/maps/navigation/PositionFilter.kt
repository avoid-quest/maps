package quest.avoid.maps.navigation

import kotlin.math.abs
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Road-mode position estimate between the admitted platform fixes and the guidance core.
 *
 * Admission (FixAdmission) decides whether a fix is fresh and precise enough to guide at all; this
 * filter decides where the traveller most probably is. It is a constant-velocity Kalman filter in a
 * local metric plane, updated with each admitted position (its reported accuracy, never below a
 * per-mode floor because receivers understate urban errors) and, when supplied, the platform's
 * speed and course. A position that disagrees with the prediction by more than the gate (several
 * standard deviations and a per-mode minimum distance) is an outlier, typically multipath off a
 * building front: it neither moves the estimate nor counts as evidence of deviation, and the
 * estimate coasts on its velocity. Outliers that persist and agree with each other are a real
 * change of track (a wrong turn after a gap, a bad prediction): after a few of them, or once the
 * estimate has coasted for too long, the filter restarts at the latest fix. A stationary receiver
 * that reports near-zero speed holds the estimate still instead of letting it wander.
 *
 * Pure and clock-injected (sample time in monotonic nanoseconds) so the JVM tests replay traces.
 */
class PositionFilter(private val profile: Profile) {
  data class Profile(
    /** Process noise: unmodelled acceleration (m/s²), including turns and braking. */
    val accelerationSigma: Double,
    /** Lower bound for a position's standard deviation (m). */
    val accuracyFloorMeters: Double,
    /** Innovation gate in standard deviations of the predicted measurement. */
    val gateSigmas: Double,
    /** Innovations below this distance are never outliers (m). */
    val minimumJumpMeters: Double,
    /** Consistent consecutive outliers after which the track restarts. */
    val outliersBeforeReset: Int,
    /** Longest coast on the predicted track before restarting at the next fix (ms). */
    val maximumCoastMillis: Long,
    /** Initial velocity uncertainty when no speed is supplied (m/s). */
    val initialSpeedSigma: Double,
  )

  data class Sample(
    val elapsedNanos: Long,
    val latitude: Double,
    val longitude: Double,
    val accuracyMeters: Double,
    val speedMps: Double? = null,
    val speedAccuracyMps: Double? = null,
    val courseDegrees: Double? = null,
    val courseAccuracyDegrees: Double? = null,
  )

  data class Estimate(
    val latitude: Double,
    val longitude: Double,
    /** Standard deviation of the estimated position (m). */
    val sigmaMeters: Double,
    val speedMps: Double,
    /** Present only while moving fast enough for a direction to be meaningful. */
    val courseDegrees: Double?,
    val courseSigmaDegrees: Double?,
    /** The sample was rejected: the estimate is the prediction from earlier samples. */
    val outlier: Boolean,
    /** The track restarted at this sample (first fix, gap or a sustained jump). */
    val reset: Boolean,
  )

  private var originLatitude = Double.NaN
  private var originLongitude = Double.NaN
  private var metersPerDegreeLongitude = 0.0
  private var lastNanos = 0L
  private var lastAcceptedNanos = 0L
  private val position = DoubleArray(2)
  private val velocity = DoubleArray(2)
  // Isotropic covariance shared by both axes: [position, position-velocity, velocity].
  private var pp = 0.0
  private var pv = 0.0
  private var vv = 0.0
  private data class Outlier(val nanos: Long, val x: Double, val y: Double, val accuracy: Double)
  private val outliers = ArrayDeque<Outlier>()
  var outlierCount = 0; private set

  val initialized get() = !originLatitude.isNaN()

  /** Forget the track: the next sample starts a new one (positioning loss, explicit retry). */
  fun reset() { originLatitude = Double.NaN; outliers.clear() }

  fun update(sample: Sample): Estimate {
    require(NavigationGeometry.valid(sample.latitude, sample.longitude))
    val accuracy = max(profile.accuracyFloorMeters, if (sample.accuracyMeters.isFinite() && sample.accuracyMeters > 0) sample.accuracyMeters else 50.0)
    if (!initialized) return start(sample, accuracy)
    // An older or repeated sample cannot move time backwards; report the current estimate.
    if (sample.elapsedNanos <= lastNanos) return estimate(outlier = false, reset = false)
    // After an outage the track, its velocity and any stop are stale (the traveller may have driven on
    // and stopped again): start over from this fix instead of judging it against the old track.
    if (sample.elapsedNanos - lastNanos > GAP_RESTART_MILLIS * 1_000_000L) return restart(sample, accuracy)
    val (x, y) = local(sample.latitude, sample.longitude)
    val dt = (sample.elapsedNanos - lastNanos) / 1e9
    // Doppler speed near zero: hold still instead of drifting with every noisy position.
    val stationary = sample.speedMps?.let { it.isFinite() && it < STATIONARY_SPEED } == true && hypot(velocity[0], velocity[1]) < 1.5
    predict(dt, if (stationary) STATIONARY_ACCELERATION else profile.accelerationSigma)
    lastNanos = sample.elapsedNanos
    val r = accuracy * accuracy
    val s = pp + r
    val ex = x - position[0]; val ey = y - position[1]
    val innovation = hypot(ex, ey)
    val gate = max(profile.minimumJumpMeters, profile.gateSigmas * sqrt(s))
    // While coasting, a fix that continues the rejected track (multipath shifts persist for a few
    // seconds) is still part of it even if the uncertainty grown meanwhile would admit it.
    val continuesStreak = followsStreak(sample.elapsedNanos, x, y, accuracy, innovation)
    if (innovation > gate || continuesStreak) {
      if (!continuesStreak) outliers.clear()
      outliers.addLast(Outlier(sample.elapsedNanos, x, y, accuracy))
      outlierCount++
      val coasting = (sample.elapsedNanos - lastAcceptedNanos) / 1_000_000L
      if (outliers.size >= profile.outliersBeforeReset || (outliers.size >= 2 && coasting > profile.maximumCoastMillis)) return restart(sample, accuracy)
      return estimate(outlier = true, reset = false)
    }
    outliers.clear()
    lastAcceptedNanos = sample.elapsedNanos
    val kp = pp / s; val kv = pv / s
    position[0] += kp * ex; position[1] += kp * ey
    velocity[0] += kv * ex; velocity[1] += kv * ey
    val newPp = (1 - kp) * pp; val newPv = (1 - kp) * pv; val newVv = vv - kv * pv
    pp = newPp; pv = newPv; vv = newVv
    measuredVelocity(sample)?.let { (vx, vy, rv) -> updateVelocity(vx, vy, rv) }
    constrainSpeed(sample)
    return estimate(outlier = false, reset = false)
  }

  /**
   * A Doppler speed with a stated accuracy of 1 m/s or better is far more precise than speeds
   * derived from noisy positions: blend the estimate's magnitude towards it, keeping its direction.
   */
  private fun constrainSpeed(sample: Sample) {
    val speed = sample.speedMps?.takeIf { it.isFinite() && it >= STATIONARY_SPEED } ?: return
    val sigma = sample.speedAccuracyMps?.takeIf { it.isFinite() && it > 0 && it <= 1.0 } ?: return
    val current = hypot(velocity[0], velocity[1])
    if (current < 0.1) return
    val gain = vv / (vv + sigma * sigma)
    val scale = (current + gain * (speed - current)) / current
    velocity[0] *= scale; velocity[1] *= scale
  }

  private fun start(sample: Sample, accuracy: Double): Estimate {
    originLatitude = sample.latitude; originLongitude = sample.longitude
    metersPerDegreeLongitude = METERS_PER_DEGREE * cos(Math.toRadians(originLatitude))
    return restart(sample, accuracy)
  }

  private fun restart(sample: Sample, accuracy: Double): Estimate {
    val (x, y) = local(sample.latitude, sample.longitude)
    // Two agreeing outliers give a direction of travel even when the platform supplies none.
    val track = outliers.takeIf { it.size >= 2 }?.let { list ->
      val a = list[list.size - 2]; val b = list.last()
      val seconds = (b.nanos - a.nanos) / 1e9
      if (seconds > 0) doubleArrayOf((b.x - a.x) / seconds, (b.y - a.y) / seconds) else null
    }
    outliers.clear()
    position[0] = x; position[1] = y
    val measured = measuredVelocity(sample)
    velocity[0] = measured?.first ?: track?.get(0) ?: 0.0
    velocity[1] = measured?.second ?: track?.get(1) ?: 0.0
    pp = accuracy * accuracy; pv = 0.0
    vv = measured?.third ?: (profile.initialSpeedSigma * profile.initialSpeedSigma)
    lastNanos = sample.elapsedNanos; lastAcceptedNanos = sample.elapsedNanos
    return estimate(outlier = false, reset = true)
  }

  /**
   * Whether a sample lies on the rejected track: where the last outlier would be had it moved with
   * the estimate, within both accuracies and a few metres, and closer to it than to the prediction.
   */
  private fun followsStreak(nanos: Long, x: Double, y: Double, accuracy: Double, innovation: Double): Boolean {
    val previous = outliers.lastOrNull() ?: return false
    val seconds = (nanos - previous.nanos) / 1e9
    if (seconds <= 0 || seconds > 5) return false
    val distance = hypot(x - previous.x - velocity[0] * seconds, y - previous.y - velocity[1] * seconds)
    return distance <= previous.accuracy + accuracy + STREAK_SLACK_METERS && distance < innovation
  }

  private fun predict(dt: Double, accelerationSigma: Double) {
    if (dt <= 0) return
    position[0] += velocity[0] * dt; position[1] += velocity[1] * dt
    val q = accelerationSigma * accelerationSigma
    val newPp = pp + 2 * dt * pv + dt * dt * vv + q * dt * dt * dt * dt / 4
    val newPv = pv + dt * vv + q * dt * dt * dt / 2
    val newVv = vv + q * dt * dt
    pp = newPp; pv = newPv; vv = newVv
  }

  /** Speed and course as a velocity measurement with an isotropic variance; null when absent or implausible. */
  private fun measuredVelocity(sample: Sample): Triple<Double, Double, Double>? {
    val speed = sample.speedMps?.takeIf { it.isFinite() && it >= 0 } ?: return null
    val speedSigma = max(0.5, sample.speedAccuracyMps?.takeIf { it.isFinite() && it > 0 } ?: 1.0)
    // Zero-velocity update: a confident Doppler "not moving" pins the velocity, so noise cannot drift the estimate.
    if (speed < STATIONARY_SPEED) return Triple(0.0, 0.0, if (speedSigma <= 1.0) STATIONARY_VELOCITY_SIGMA * STATIONARY_VELOCITY_SIGMA else speedSigma * speedSigma)
    val course = sample.courseDegrees?.takeIf { it.isFinite() } ?: return null
    val courseSigma = min(60.0, sample.courseAccuracyDegrees?.takeIf { it.isFinite() && it > 0 } ?: 30.0)
    val radians = Math.toRadians(course)
    val cross = speed * sin(Math.toRadians(courseSigma))
    val sigma = max(speedSigma, cross)
    return Triple(speed * sin(radians), speed * cos(radians), sigma * sigma)
  }

  private fun updateVelocity(vx: Double, vy: Double, rv: Double) {
    val s = vv + rv
    val ex = vx - velocity[0]; val ey = vy - velocity[1]
    // A Doppler reading far from the track (multipath) is ignored like a position outlier.
    if (hypot(ex, ey) > max(3.0, profile.gateSigmas * sqrt(s))) return
    val kp = pv / s; val kv = vv / s
    position[0] += kp * ex; position[1] += kp * ey
    velocity[0] += kv * ex; velocity[1] += kv * ey
    val newPp = pp - kp * pv; val newPv = (1 - kv) * pv; val newVv = (1 - kv) * vv
    pp = newPp; pv = newPv; vv = newVv
  }

  private fun estimate(outlier: Boolean, reset: Boolean): Estimate {
    val speed = hypot(velocity[0], velocity[1])
    val speedSigma = sqrt(max(0.0, vv))
    val moving = speed >= MOVING_SPEED && speed > speedSigma
    val course = if (moving) (Math.toDegrees(atan2(velocity[0], velocity[1])) + 360) % 360 else null
    return Estimate(
      latitude = originLatitude + position[1] / METERS_PER_DEGREE,
      longitude = originLongitude + position[0] / metersPerDegreeLongitude,
      sigmaMeters = sqrt(max(0.0, pp)), speedMps = speed,
      courseDegrees = course, courseSigmaDegrees = if (moving) Math.toDegrees(atan(speedSigma / speed)) else null,
      outlier = outlier, reset = reset,
    )
  }

  private fun local(latitude: Double, longitude: Double) =
    (longitude - originLongitude) * metersPerDegreeLongitude to (latitude - originLatitude) * METERS_PER_DEGREE

  companion object {
    private const val METERS_PER_DEGREE = 6_371_000 * Math.PI / 180
    /** Below this platform speed a fix counts as stationary (m/s). */
    const val STATIONARY_SPEED = 0.5
    private const val MOVING_SPEED = 0.7
    /** Process noise while the platform reports no motion (m/s²). */
    private const val STATIONARY_ACCELERATION = 0.05
    private const val STREAK_SLACK_METERS = 5.0
    private const val STATIONARY_VELOCITY_SIGMA = 0.1
    /** Silence after which the next fix starts a new track (short dropouts keep coasting). */
    const val GAP_RESTART_MILLIS = 5_000L

    fun forMode(mode: String) = PositionFilter(when (mode) {
      "car" -> Profile(accelerationSigma = 3.0, accuracyFloorMeters = 5.0, gateSigmas = 3.5, minimumJumpMeters = 15.0,
        outliersBeforeReset = 4, maximumCoastMillis = 5_000, initialSpeedSigma = 8.0)
      "bicycle" -> Profile(accelerationSigma = 1.5, accuracyFloorMeters = 4.0, gateSigmas = 3.5, minimumJumpMeters = 12.0,
        outliersBeforeReset = 4, maximumCoastMillis = 5_000, initialSpeedSigma = 4.0)
      else -> Profile(accelerationSigma = 0.8, accuracyFloorMeters = 4.0, gateSigmas = 3.5, minimumJumpMeters = 10.0,
        outliersBeforeReset = 5, maximumCoastMillis = 6_000, initialSpeedSigma = 1.5)
    })
  }
}
