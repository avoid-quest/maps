package quest.avoid.maps.navigation

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import uniffi.ferrostar.GeographicCoordinate

/**
 * While a pedestrian walks backwards from the start, the projection can stay pinned at zero
 * until the deviation threshold. Warn only on a straight departure with sustained displacement
 * behind it. Never infer a U-turn from a compass reading, nor change progress or rerouting.
 * A new engine owns a new window. Only relative distances survive between fixes.
 */
internal class WalkingDeparture private constructor(
  private val origin: GeographicCoordinate, private val east: Double, private val north: Double,
) {
  private data class Sample(val ms: Long, val behind: Double, val side: Double, val accuracy: Double)
  private val samples = ArrayDeque<Sample>()
  private var confirmations = 0
  private var farthest = 0.0

  fun reset() {
    samples.clear()
    confirmations = 0
    farthest = 0.0
  }

  fun update(
    ms: Long, latitude: Double, longitude: Double, accuracy: Double, snapped: GeographicCoordinate,
    firstStep: Boolean, toManeuver: Double, stationary: Boolean,
  ): Boolean {
    if (!firstStep || !(toManeuver >= 40.0) || stationary || !(accuracy > 0.0 && accuracy <= 8.0) ||
        !NavigationGeometry.valid(latitude, longitude) || !(RouteGuideIndex.distance(origin, snapped) <= 3.0)) {
      reset()
      return false
    }
    val x = (longitude - origin.lng) * cos(Math.toRadians(origin.lat)) * METRES_PER_DEGREE
    val y = (latitude - origin.lat) * METRES_PER_DEGREE
    val here = Sample(ms, -(x * east + y * north), x * north - y * east, accuracy)
    val last = samples.lastOrNull()
    if (last != null) {
      if (ms == last.ms) return confirmations >= 3
      val gap = ms - last.ms
      if (gap !in 1..MAX_GAP_MS ||
          hypot(here.behind - last.behind, here.side - last.side) > maxOf(7.0, gap * 0.003 + 2.0)) reset()
    }
    samples.addLast(here)
    while (ms - samples.first().ms > 18_000) samples.removeFirst()
    val first = samples.first()
    val middle = samples[samples.size / 2]
    val seconds = (ms - first.ms) / 1000.0
    if (confirmations >= 3) {
      farthest = maxOf(farthest, here.behind)
      // Clear promptly on a return, a crossing or a stop, without flickering on sidewalk jitter.
      if (farthest - here.behind >= maxOf(5.0, accuracy) || here.behind < 8.0 || abs(here.side) > 12.0 ||
          (seconds >= 14 && here.behind - middle.behind < 1.0)) reset()
      return confirmations >= 3
    }

    val retreat = here.behind - first.behind
    // Require motion in both halves of the window, inside a 30-degree cone behind the route.
    // Two accuracy radii in quadrature guard against drift when reported precision is poorer.
    val away = samples.size >= 6 && seconds >= 6 && here.behind >= 18 && abs(here.side) <= 12 &&
      retreat >= maxOf(18.0, 2 * hypot(first.accuracy, accuracy)) && retreat / seconds in 0.7..2.6 &&
      abs(here.side - first.side) <= retreat * 0.577 &&
      minOf(here.behind - middle.behind, middle.behind - first.behind) >= retreat * 0.25 &&
      samples.maxOf { it.behind } - here.behind < 3
    confirmations = if (away) confirmations + 1 else 0
    if (confirmations >= 3) farthest = here.behind
    return confirmations >= 3
  }

  companion object {
    const val MAX_GAP_MS = 3_000L
    private const val METRES_PER_DEGREE = 111_195.0

    /** Require the first 20 m of this step to keep a single direction, even on sparse geometry. */
    fun create(mode: String, geometry: List<GeographicCoordinate>): WalkingDeparture? {
      if (mode != "walk" || geometry.size < 2) return null
      val start = geometry.first()
      val longitudeScale = cos(Math.toRadians(start.lat)) * METRES_PER_DEGREE
      var east = 0.0
      var north = 0.0
      var length = 0.0
      for (i in 1 until geometry.size) {
        val x = (geometry[i].lng - geometry[i - 1].lng) * longitudeScale
        val y = (geometry[i].lat - geometry[i - 1].lat) * METRES_PER_DEGREE
        val distance = hypot(x, y)
        if (distance < 0.1) continue
        if (!distance.isFinite() || abs(geometry[i].lng - geometry[i - 1].lng) > 180) return null
        if (length == 0.0) { east = x / distance; north = y / distance }
        // A bend of more than 20 degrees could be the correct path around a corner.
        if (east * x + north * y < distance * cos(Math.toRadians(20.0))) return null
        length += distance
        if (length >= 20.0) return WalkingDeparture(start, east, north)
      }
      return null
    }
  }
}
