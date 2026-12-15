package quest.avoid.maps.navigation

import kotlin.math.cos
import kotlin.math.sin
import org.junit.Assert.*
import org.junit.Test
import uniffi.ferrostar.GeographicCoordinate

class WalkingDepartureTest {
  private val start = GeographicCoordinate(45.0, 7.0)

  private fun point(along: Double, side: Double = 0.0, bearing: Double = 0.0): GeographicCoordinate {
    val angle = Math.toRadians(bearing)
    return GeographicCoordinate(
      start.lat + (along * cos(angle) - side * sin(angle)) / 111_195,
      start.lng + (along * sin(angle) + side * cos(angle)) / (111_195 * cos(Math.toRadians(start.lat))),
    )
  }

  private fun departure(bearing: Double = 0.0) =
    requireNotNull(WalkingDeparture.create("walk", listOf(start, start, point(80.0, bearing = bearing))))

  private fun WalkingDeparture.fix(
    second: Int, along: Double = -1.5 * second, side: Double = 0.0, accuracy: Double = 5.0,
    snapped: GeographicCoordinate = start, first: Boolean = true, toTurn: Double = 80.0,
    stationary: Boolean = false, bearing: Double = 0.0,
  ): Boolean {
    val raw = point(along, side, bearing)
    return update(second * 1000L, raw.lat, raw.lng, accuracy, snapped, first, toTurn, stationary)
  }

  private fun warning() = departure().apply {
    for (second in 0..15) fix(second)
    assertTrue(fix(16))
  }

  @Test fun straightWalkAwayFromPinnedStartNeedsThreeConfirmationsWithoutCompassOrSpeed() {
    for (bearing in listOf(0.0, 90.0, 197.0, 359.0)) {
      val tracker = departure(bearing)
      for (t in 0..13) assertFalse(tracker.fix(t, -1.53 * t, side = 4.0, bearing = bearing))
      // Repeated GPS and fused samples are one observation.
      repeat(3) { assertFalse(tracker.fix(13, -1.53 * 13, side = 4.0, bearing = bearing)) }
      assertTrue(tracker.fix(14, -1.53 * 14, side = 4.0, bearing = bearing))
      assertTrue(tracker.fix(15, -1.53 * 15, side = 4.0, bearing = bearing))
    }
  }

  @Test fun oppositeWalkOnAnOffsetStreetTriggersBeforeTheNormalDeviationThreshold() {
    // At 1.4 m/s, a slightly oblique sidewalk should still warn well before a 50 m detour.
    val tracker = departure(197.0)
    val advisories = (0..32).filter { t ->
      tracker.fix(t, -1.4 * t, side = 4.0 + 0.1 * t, bearing = 197.0)
    }
    assertEquals(15, advisories.first())
    assertEquals(32, advisories.last())
  }

  @Test fun aRouteReplacementOrLostSignalNeedsAnIndependentTrace() {
    val previous = warning()
    previous.reset()
    val replacement = departure()
    for (t in 17..24) {
      assertFalse(previous.fix(t))
      assertFalse(replacement.fix(t))
    }
    assertFalse(warning().fix(20))
    assertFalse(warning().fix(17, accuracy = 8.1))
    assertFalse(warning().fix(17, stationary = true))
    assertFalse(warning().fix(17, accuracy = Double.NaN))
    assertFalse(warning().fix(17, along = Double.NaN))
  }

  @Test fun noAdvisoryDuringOrNearTurnsEvenIfTheProjectionLooksPinned() {
    assertNull(WalkingDeparture.create("walk", listOf(start, point(12.0))))
    assertNull(WalkingDeparture.create("walk", listOf(start, point(8.0), point(-30.0))))
    assertNull(WalkingDeparture.create("walk", listOf(start, point(10.0), point(10.0, 70.0))))
    assertFalse(warning().fix(17, first = false))
    assertFalse(warning().fix(17, toTurn = 39.9))
    assertFalse(warning().fix(17, snapped = point(4.0)))
    for (mode in listOf("transit", "bicycle", "car")) {
      assertNull(WalkingDeparture.create(mode, listOf(start, point(80.0))))
    }
  }

  @Test fun nearbyCrossingApproachJitterAndSinglePositionJumpsAreInconclusive() {
    val paths = listOf<(Int) -> Pair<Double, Double>>(
      { t -> t * 1.4 to 5.0 },                 // forward
      { t -> -42 + t * 1.5 to 2.0 },           // approaching the start from behind
      { t -> -1.0 to t * 1.5 },                // crossing the road
      { t -> -1.0 * t to t * 1.0 },            // oblique path
      { t -> -t * 1.5 to 18.0 },               // parallel street
      { t -> 5 * sin(t * 0.3) to cos(t * 0.2) },
      { t -> (if (t >= 10) -24.0 else 0.0) to 0.0 },
      { t -> -3.2 * t to 0.0 },                // too fast to assume a walk
    )
    for (path in paths) {
      val tracker = departure()
      for (t in 0..32) {
        val (along, side) = path(t)
        assertFalse(tracker.fix(t, along, side))
      }
    }
  }

  @Test fun aReliableStopVetoesEvenSmoothStationaryDrift() {
    val tracker = departure()
    for (t in 0..30) assertFalse(tracker.fix(t, stationary = true))
  }

  @Test fun reversalClearsBeforeWalkingBackToTheStartAndAStopClearsWithoutSpeed() {
    val returning = warning()
    assertTrue(returning.fix(17, -23.0))
    assertFalse(returning.fix(20, -18.5))
    for (t in 21..32) assertFalse(returning.fix(t, -18.5 + (t - 20) * 1.5))
    val stopped = warning()
    for (t in 17..26) stopped.fix(t, -24.0)
    assertFalse(stopped.fix(27, -24.0))
  }

  @Test fun uncertainSamplesRequireMoreDisplacementAndUninterruptedEvidence() {
    val tracker = departure()
    for (t in 0..16) assertFalse(tracker.fix(t, accuracy = 8.0))
    assertFalse(tracker.fix(17, accuracy = 8.0))
    assertTrue(tracker.fix(18, accuracy = 8.0))
    val intermittent = departure()
    for (t in 0..30) assertFalse(intermittent.fix(t, accuracy = if (t % 9 == 0) 10.0 else 5.0))
  }
}
