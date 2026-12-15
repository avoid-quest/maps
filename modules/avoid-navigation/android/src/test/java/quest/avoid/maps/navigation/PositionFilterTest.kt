package quest.avoid.maps.navigation

import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.*
import org.junit.Test

/**
 * Replays the synthetic urban traces of tests/android-qa/gps (bias random walk, white noise,
 * multipath jumps, dropouts and a tunnel gap along public Turin routes) through the road filter.
 * Two transports: the emulator's NMEA path (speed and course, accuracy always reported as 5 m, so
 * multipath arrives looking precise) and a provider with honest accuracy but no speed or course.
 */
class PositionFilterTest {
  private data class Row(val t: Int, val lat: Double, val lon: Double, val acc: Double, val speed: Double, val course: Double,
    val truthLat: Double, val truthLon: Double, val truthSpeed: Double, val tags: Set<String>)

  private fun trace(mode: String): List<Row> {
    val stream = requireNotNull(javaClass.classLoader?.getResourceAsStream("gps/$mode-1.csv")) { "missing fixture $mode" }
    return stream.bufferedReader().readLines().filter { it.isNotBlank() && !it.startsWith("#") && !it.startsWith("t,") }.map { line ->
      val c = line.split(",")
      Row(c[0].toInt(), c[1].toDouble(), c[2].toDouble(), c[3].toDouble(), c[4].toDouble(), c[5].toDouble(),
        c[6].toDouble(), c[7].toDouble(), c[9].toDouble(), c.getOrElse(10) { "" }.split("+").filter { it.isNotEmpty() }.toSet())
    }
  }

  private data class Replay(val errors: List<Double>, val rawErrors: List<Double>, val jumps: Int, val multipathOutliers: Int,
    val multipath: Int, val stationaryDrift: Double, val rawStationaryDrift: Double)

  private fun replay(mode: String, nmea: Boolean, jumpMeters: Double): Replay {
    val filter = PositionFilter.forMode(mode)
    val errors = mutableListOf<Double>(); val rawErrors = mutableListOf<Double>()
    var jumps = 0; var multipathOutliers = 0; var multipath = 0
    var previous: Pair<Row, PositionFilter.Estimate>? = null
    var drift = 0.0; var rawDrift = 0.0
    for (row in trace(mode)) {
      val estimate = filter.update(PositionFilter.Sample(row.t * 1_000_000_000L, row.lat, row.lon,
        accuracyMeters = if (nmea) 5.0 else row.acc,
        speedMps = if (nmea) row.speed else null, speedAccuracyMps = if (nmea) 0.5 else null,
        courseDegrees = if (nmea) row.course else null, courseAccuracyDegrees = if (nmea) 30.0 else null))
      errors += NavigationGeometry.distance(estimate.latitude, estimate.longitude, row.truthLat, row.truthLon)
      rawErrors += NavigationGeometry.distance(row.lat, row.lon, row.truthLat, row.truthLon)
      if ("multipath" in row.tags) { multipath++; if (estimate.outlier) multipathOutliers++ }
      previous?.let { (before, last) ->
        if (row.t - before.t == 1) {
          // Compare the estimate's step with the true step: a jump is what the traveller would see.
          val (ex, ey) = delta(last.latitude, last.longitude, estimate.latitude, estimate.longitude)
          val (tx, ty) = delta(before.truthLat, before.truthLon, row.truthLat, row.truthLon)
          if (Math.hypot(ex - tx, ey - ty) > jumpMeters) jumps++
          if (before.truthSpeed == 0.0 && row.truthSpeed == 0.0) {
            drift += Math.hypot(ex, ey)
            val (rx, ry) = delta(before.lat, before.lon, row.lat, row.lon)
            rawDrift += Math.hypot(rx, ry)
          }
        }
      }
      previous = row to estimate
    }
    return Replay(errors, rawErrors, jumps, multipathOutliers, multipath, drift, rawDrift)
  }

  private fun delta(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Pair<Double, Double> {
    val k = 6_371_000 * Math.PI / 180
    return (lon2 - lon1) * k * cos(Math.toRadians(lat1)) to (lat2 - lat1) * k
  }
  private fun List<Double>.p(q: Double) = sorted()[((size - 1) * q).toInt()]
  private fun rawJumps(mode: String, jumpMeters: Double): Int = trace(mode).zipWithNext().count { (a, b) ->
    if (b.t - a.t != 1) return@count false
    val (ex, ey) = delta(a.lat, a.lon, b.lat, b.lon)
    val (tx, ty) = delta(a.truthLat, a.truthLon, b.truthLat, b.truthLon)
    Math.hypot(ex - tx, ey - ty) > jumpMeters
  }

  @Test fun printReplayMetrics() {
    for (mode in listOf("car", "bicycle", "walk")) for (nmea in listOf(true, false)) {
      val jump = mapOf("car" to 10.0, "bicycle" to 8.0, "walk" to 6.0).getValue(mode)
      val r = replay(mode, nmea, jump)
      println("$mode nmea=$nmea jumps=${r.jumps} raw=${rawJumps(mode, jump)} p50=${"%.1f".format(r.errors.p(0.5))} p95=${"%.1f".format(r.errors.p(0.95))} " +
        "max=${"%.1f".format(r.errors.max())} rawP95=${"%.1f".format(r.rawErrors.p(0.95))} rawMax=${"%.1f".format(r.rawErrors.max())} " +
        "mp=${r.multipathOutliers}/${r.multipath} stoppedTravel=${"%.0f".format(r.stationaryDrift)}m raw=${"%.0f".format(r.rawStationaryDrift)}m")
    }
  }

  @Test fun drivingTraceKeepsMultipathOutOfThePositionOnEveryTransport() {
    for (nmea in listOf(true, false)) {
      val replay = replay("car", nmea, jumpMeters = 10.0)
      val raw = rawJumps("car", 10.0)
      assertTrue("raw trace must be noisy: $raw", raw >= 25)
      assertTrue("nmea=$nmea jumps ${replay.jumps} vs raw $raw", replay.jumps * 5 <= raw)
      // Without Doppler a multipath jump with an honest (large) accuracy still pulls a little.
      assertTrue("nmea=$nmea max error ${replay.errors.max()}", replay.errors.max() < if (nmea) 30.0 else 40.0)
      assertTrue(replay.rawErrors.max() > 50.0)
      assertTrue("nmea=$nmea p95 ${replay.errors.p(0.95)} vs ${replay.rawErrors.p(0.95)}", replay.errors.p(0.95) < replay.rawErrors.p(0.95))
      // Stopped at lights: with Doppler "not moving" the estimate barely moves while raw fixes wander.
      if (nmea) assertTrue("stopped ${replay.stationaryDrift} vs raw ${replay.rawStationaryDrift}", replay.stationaryDrift * 5 < replay.rawStationaryDrift)
    }
    val nmea = replay("car", true, 10.0)
    assertTrue("multipath outliers ${nmea.multipathOutliers}/${nmea.multipath}", nmea.multipathOutliers * 10 >= nmea.multipath * 6)
  }

  @Test fun cyclingAndWalkingTracesLoseTheirJumpsWithoutLosingTheTrack() {
    for ((mode, jump) in listOf("bicycle" to 8.0, "walk" to 6.0)) {
      for (nmea in listOf(true, false)) {
        val replay = replay(mode, nmea, jump)
        val raw = rawJumps(mode, jump)
        assertTrue("$mode nmea=$nmea jumps ${replay.jumps} vs raw $raw", replay.jumps * 4 <= raw)
        // A tunnel exit in an urban canyon followed by multipath, without Doppler, is the one case
        // the filter can only follow; it is never worse than the raw fixes.
        assertTrue("$mode nmea=$nmea max error ${replay.errors.max()}", replay.errors.max() < if (nmea) 30.0 else replay.rawErrors.max())
        assertTrue("$mode nmea=$nmea p95 ${replay.errors.p(0.95)} vs ${replay.rawErrors.p(0.95)}", replay.errors.p(0.95) <= replay.rawErrors.p(0.95))
      }
    }
  }

  private fun straight(filter: PositionFilter, fromSecond: Int, seconds: Int, speed: Double, course: Double): PositionFilter.Estimate {
    var last: PositionFilter.Estimate? = null
    for (i in 0 until seconds) {
      val distance = speed * i
      last = filter.update(sample(fromSecond + i, distance * cos(Math.toRadians(course)), distance * sin(Math.toRadians(course)), 5.0, speed, course))
    }
    return requireNotNull(last)
  }
  private val origin = 45.0600 to 7.6800
  private fun sample(second: Int, north: Double, east: Double, accuracy: Double = 5.0, speed: Double? = null, course: Double? = null) =
    PositionFilter.Sample(second * 1_000_000_000L, origin.first + north / 111_195.0, origin.second + east / (111_195.0 * cos(Math.toRadians(origin.first))),
      accuracy, speed, if (speed != null) 0.5 else null, course, if (course != null) 20.0 else null)
  private fun PositionFilter.Estimate.north() = (latitude - origin.first) * 111_195.0
  private fun PositionFilter.Estimate.east() = (longitude - origin.second) * 111_195.0 * cos(Math.toRadians(origin.first))

  @Test fun aSingleJumpReportedAsPreciseIsIgnoredAndTheEstimateCoasts() {
    val filter = PositionFilter.forMode("car")
    straight(filter, 0, 10, 10.0, 0.0)
    // 45 m to the east, reported at 5 m: multipath off a building front.
    val jump = filter.update(sample(10, 100.0, 45.0, 5.0, 10.0, 0.0))
    assertTrue(jump.outlier)
    assertEquals(100.0, jump.north(), 3.0)
    assertEquals(0.0, jump.east(), 3.0)
    val back = filter.update(sample(11, 110.0, 0.0, 5.0, 10.0, 0.0))
    assertFalse(back.outlier)
    assertEquals(0.0, back.east(), 3.0)
  }

  @Test fun aRealTurnIsFollowedWithinTwoSeconds() {
    val filter = PositionFilter.forMode("car")
    straight(filter, 0, 10, 10.0, 0.0)
    // Turn right at 90 m: the platform course follows the road.
    var estimate: PositionFilter.Estimate? = null
    for (i in 1..4) estimate = filter.update(sample(9 + i, 90.0, 10.0 * i, 5.0, 10.0, 90.0)).also { if (i >= 2) assertFalse(it.outlier) }
    assertEquals(40.0, requireNotNull(estimate).east(), 6.0)
    assertEquals(90.0, estimate.north(), 6.0)
    assertEquals(90.0, requireNotNull(estimate.courseDegrees), 15.0)
  }

  @Test fun aSustainedConsistentJumpRestartsTheTrack() {
    val filter = PositionFilter.forMode("car")
    straight(filter, 0, 10, 10.0, 0.0)
    // The real position is 80 m east (a parallel road after a gap): consecutive agreeing fixes.
    val results = (0 until 5).map { i -> filter.update(sample(10 + i, 100.0 + 10 * i, 80.0, 6.0, 10.0, 0.0)) }
    assertTrue(results.first().outlier)
    val restarted = results.indexOfFirst { it.reset }
    assertTrue("restart at $restarted", restarted in 1..4)
    assertEquals(80.0, results.last().east(), 5.0)
  }

  @Test fun aTunnelGapAcceptsTheFirstFixesAfterIt() {
    val filter = PositionFilter.forMode("car")
    straight(filter, 0, 10, 10.0, 0.0)
    // Ten silent seconds at a slower, unknown speed; the coarse first fix is 25 m off the prediction.
    val after = filter.update(sample(20, 165.0, 8.0, 30.0, 6.0, 0.0))
    assertFalse(after.outlier)
  }

  @Test fun afterAnOutageTheFirstFixRestartsTheTrackEvenWhenStandingStill() {
    // Stopped at a light, then 40 s without fixes while the car drives on; it is standing still again
    // 320 m further along when fixes return. The stale stop must not turn the new position into a jump.
    val filter = PositionFilter.forMode("car")
    straight(filter, 0, 10, 10.0, 0.0)
    repeat(5) { filter.update(sample(10 + it, 90.0, 0.0, 5.0, 0.0, null)) }
    val resumed = (0 until 3).map { filter.update(sample(55 + it, 410.0, 0.0, 5.0, 0.0, null)) }
    assertTrue(resumed.none { it.outlier })
    assertEquals(410.0, resumed.first().north(), 3.0)
    // Moving again after a gap: the old velocity does not survive it either.
    val moving = PositionFilter.forMode("car")
    straight(moving, 0, 10, 10.0, 0.0)
    val turned = moving.update(sample(40, 90.0, 300.0, 5.0, 8.0, 90.0))
    assertFalse(turned.outlier)
    assertEquals(300.0, turned.east(), 3.0)
    assertEquals(8.0, turned.speedMps, 1.0)
  }

  @Test fun theRuntimeChainRecoversWithinSecondsAfterAStationaryOutage() {
    // Admission, the raw-fix jump guard and the filter, wired as NavigationRuntime wires them.
    val policy = RoadGuidancePolicy.fix("car")
    val admission = FixAdmission<Unit>(policy, 0, startedImmediately = true)
    val jumps = JumpGuard(policy.maximumPlausibleSpeed.toDouble())
    val filter = PositionFilter.forMode("car")
    var second = 0
    fun at(north: Double, speed: Double): Pair<FixAdmission.Outcome, PositionFilter.Estimate?> {
      second += 1
      val fix = sample(second, north, 0.0, 5.0, speed, if (speed > 0.5) 0.0 else null)
      val implausible = jumps.implausible(fix.elapsedNanos, fix.latitude, fix.longitude, fix.accuracyMeters)
      val result = admission.onFix(second * 1_000L, fix.elapsedNanos, 0, fix.accuracyMeters, true, Unit, implausible)
      if (result.outcome == FixAdmission.Outcome.ACCEPTED || result.outcome == FixAdmission.Outcome.RECOVERING) {
        jumps.admitted(fix.elapsedNanos, fix.latitude, fix.longitude, fix.accuracyMeters)
      }
      return result.outcome to if (result.outcome == FixAdmission.Outcome.ACCEPTED) filter.update(fix) else null
    }
    repeat(10) { at(10.0 * it, 10.0) }
    repeat(5) { at(90.0, 0.0) }
    // 40 s without fixes pauses guidance; meanwhile the car drove on and stopped again 320 m ahead.
    second += 40
    assertTrue(admission.onTick(second * 1_000L) is FixAdmission.Tick.Degraded)
    val resumed = (0 until 6).map { at(410.0, 0.0) }
    assertEquals(FixAdmission.Outcome.RECOVERING, resumed.first().first)
    // Driving recovery needs two fixes; from then on every fix is admitted and drawn where it is.
    for ((outcome, estimate) in resumed.drop(1)) {
      assertEquals(FixAdmission.Outcome.ACCEPTED, outcome)
      assertFalse(requireNotNull(estimate).outlier)
      assertEquals(410.0, estimate.north(), 3.0)
    }
    assertTrue(admission.current(second * 1_000L))
    // A genuine teleport-like jump between consecutive fixes is still refused by the guard.
    assertTrue(jumps.implausible((second + 1) * 1_000_000_000L, origin.first + 2_000 / 111_195.0, origin.second, 5.0))
  }

  @Test fun aStationaryReceiverHoldsItsEstimate() {
    val filter = PositionFilter.forMode("walk")
    val random = java.util.Random(4)
    var last: PositionFilter.Estimate? = null
    var travelled = 0.0
    var raw = 0.0
    var previousRaw = 0.0 to 0.0
    for (i in 0 until 60) {
      val north = random.nextGaussian() * 5; val east = random.nextGaussian() * 5
      val estimate = filter.update(sample(i, north, east, 6.0, 0.1, null))
      // The first fixes average in; afterwards the puck should be nearly still.
      if (i >= 30) {
        last?.let { travelled += Math.hypot(estimate.north() - it.north(), estimate.east() - it.east()) }
        raw += Math.hypot(north - previousRaw.first, east - previousRaw.second)
      }
      previousRaw = north to east
      last = estimate
    }
    assertTrue("travelled $travelled m vs raw $raw m", travelled < 6.0 && raw > 150)
    assertEquals(0.0, Math.hypot(requireNotNull(last).north(), last.east()), 3.0)
    assertNull(last.courseDegrees)
  }

  @Test fun aPreciseDopplerSpeedKeepsTheEstimatedSpeedSteadyThroughPositionNoise() {
    val filter = PositionFilter.forMode("car")
    val random = java.util.Random(9)
    val speeds = (0 until 40).map { i ->
      filter.update(sample(i, 12.0 * i + random.nextGaussian() * 6, random.nextGaussian() * 6, 5.0, 12.0 + random.nextGaussian() * 0.2, 0.0)).speedMps
    }
    // The presentation lead and the zoom follow this speed: it must not swing with the positions.
    assertTrue(speeds.drop(5).all { kotlin.math.abs(it - 12.0) < 1.0 })
  }

  @Test fun repeatedOrOlderSamplesDoNotMoveTheEstimate() {
    val filter = PositionFilter.forMode("bicycle")
    straight(filter, 0, 5, 5.0, 90.0)
    val first = filter.update(sample(5, 0.0, 25.0, 5.0, 5.0, 90.0))
    val again = filter.update(sample(5, 0.0, 60.0, 5.0, 5.0, 90.0))
    assertEquals(first.east(), again.east(), 0.001)
    val older = filter.update(sample(3, 0.0, -50.0, 5.0, 5.0, 90.0))
    assertEquals(first.east(), older.east(), 0.001)
  }

  @Test fun networkFixesAreIgnoredWhileSatelliteFixesFlow() {
    val preference = ProviderPreference()
    val s = 1_000_000_000L
    assertTrue(preference.admit("network", 0, 30.0))
    assertTrue(preference.admit("gps", 1 * s, 8.0))
    // The fused copy of the same GPS sample passes on to admission's duplicate check.
    assertTrue(preference.admit("fused", 1 * s + 1_000_000, 8.0))
    assertFalse(preference.admit("network", s + s / 2, 30.0))
    assertFalse(preference.admit("fused", 2 * s + s / 2, 25.0))
    // Clearly more precise than a poor GPS fix.
    assertTrue(preference.admit("gps", 3 * s, 40.0))
    assertTrue(preference.admit("network", 3 * s + s / 2, 15.0))
    // GPS silent for more than three seconds: the network fix keeps guidance going.
    assertTrue(preference.admit("network", 7 * s, 30.0))
    assertEquals(2, preference.skipped)
    preference.reset()
    assertTrue(preference.admit("network", 8 * s, 30.0))
  }
}
