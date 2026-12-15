package quest.avoid.maps.navigation

import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin

/** Only progress confirmed by the rider can survive an interruption. */
data class TransitCheckpoint(val legIndex: Int, val aboard: Boolean)

data class TransitUpdate(
  val fields: Map<String, Any?>,
  val announcement: String? = null,
  val completed: Boolean = false,
)

/** Recheck the planner's one-minute tolerance after permission and foreground
 * waits. This applies to a new Start only, never to Riprendi or an active ride. */
internal fun firstBoardingAvailable(plan: Map<String, Any?>, now: Long): Boolean {
  val legs = plan["legs"] as? List<*> ?: return false
  val boarding = legs.firstOrNull { (it as? Map<*, *>)?.get("transitLeg") == true } as? Map<*, *> ?: return false
  val departure = (boarding["departureAt"] as? Number)?.toDouble() ?: return false
  return departure.isFinite() && departure.toLong() >= now - 60_000
}

/** Follows the selected itinerary locally. GPS never establishes boarding or alighting. */
class TransitJourneyEngine(
  plan: Map<String, Any?>,
  private val accuracyLimitMeters: Double = RoadGuidancePolicy.fix("transit").maximumGuidanceAccuracyMeters,
  resume: TransitCheckpoint? = null,
  private val nowMs: () -> Long = System::currentTimeMillis,
) {
  private data class Point(val latitude: Double, val longitude: Double)
  private data class Leg(
    val index: Int, val transit: Boolean, val interline: Boolean,
    val line: String?, val headsign: String?, val from: String, val to: String,
    val start: Point?, val end: Point?, val geometry: List<Point>, val distance: Double,
    val departure: Long, val arrival: Long, val timing: String,
  )
  private data class Segment(val legs: List<Leg>, val ambiguousEnd: Boolean) {
    val first get() = legs.first()
    val last get() = legs.last()
    val transit get() = first.transit
    val lines get() = legs.mapNotNull { it.line }.distinct()
    val timing get() = legs.map { it.timing }.distinct().singleOrNull() ?: "unknown"
    val hasWalkTrace = !transit && first.geometry.any { it != first.geometry.first() }
  }
  private val fetchedAt = number(plan["fetchedAt"]).toLong()
  private val source = text(plan["source"], 200)
  private val segments: List<Segment>
  private val legCount: Int
  private var segmentIndex = 0
  private var phase = "walk"
  private var position: Point? = null
  private var accuracy = 0.0
  private val announced = mutableSetOf<String>()
  private var lastConfirmation: Pair<String, Long>? = null
  private var undo: TransitCheckpoint? = null

  init {
    require(plan["mode"] == "transit") { "Invalid transit mode" }
    // Plan age is shown and offered for refresh; it never blocks manual following (product decision).
    require(fetchedAt > 0 && nowMs() - fetchedAt >= 0) { "Invalid transit retrieval time" }
    val rawLegs = plan["legs"] as? List<*> ?: throw IllegalArgumentException("Missing transit legs")
    require(rawLegs.size in 1..64) { "Invalid transit leg count" }
    var pointCount = 0
    val legs = rawLegs.mapIndexed { index, raw ->
      val leg = raw as? Map<*, *> ?: throw IllegalArgumentException("Invalid transit leg")
      val transit = leg["transitLeg"] as? Boolean ?: throw IllegalArgumentException("Missing transit type")
      require(transit || leg["mode"] == "walk") { "Unsupported transfer mode" }
      val timing = text(leg["timingStatus"], 16)
      require(timing in setOf("scheduled", "prediction", "unknown")) { "Cancelled or invalid transit leg" }
      val geometry = leg["geometry"] as? List<*> ?: emptyList<Any?>()
      pointCount += geometry.size
      require(pointCount <= 100_000) { "Transit geometry is too large" }
      val points = geometry.map { point(it) ?: throw IllegalArgumentException("Invalid transit coordinate") }
      val start = stopPoint(leg["fromStop"]) ?: points.firstOrNull()
      val end = stopPoint(leg["toStop"]) ?: points.lastOrNull()
      val distance = number(leg["distanceMeters"])
      val duration = number(leg["durationSeconds"])
      val departure = number(leg["departureAt"]).toLong()
      val arrival = number(leg["arrivalAt"]).toLong()
      require(distance in 0.0..2_000_000.0 && duration in 0.0..604_800.0 && departure > 0 &&
        arrival >= departure && kotlin.math.abs((arrival - departure) / 1000.0 - duration) <= 1) { "Invalid transit timing" }
      Leg(index, transit, leg["interlineWithPreviousLeg"] == true,
        optionalText(leg["line"]), optionalText(leg["headsign"]), text(leg["from"]), text(leg["to"]),
        start, end, points, distance, departure, arrival, timing)
    }
    legs.zipWithNext().forEach { (before, after) ->
      require(after.departure >= before.arrival) { "Overlapping transit legs" }
      require(!after.interline || (before.transit && after.transit)) { "Invalid interline connection" }
    }
    // The Start check belongs to the command boundary. On resumption the rider
    // may already be aboard and must not lose confirmed progress.
    require(!legs.first().interline) { "Invalid initial interline connection" }
    legCount = legs.size
    val grouped = mutableListOf<MutableList<Leg>>()
    for (leg in legs) {
      // Only the provider's explicit same-vehicle flag permits combining transit legs.
      if (leg.interline) grouped.last().add(leg) else grouped.add(mutableListOf(leg))
    }
    // Inspect the bounded geometry once at admission, rather than on every location callback.
    segments = grouped.map { Segment(it.toList(), ambiguousEndpoint(it)) }
    if (resume != null) {
      segmentIndex = segments.indexOfFirst { it.first.index == resume.legIndex }
      require(segmentIndex >= 0 && (!resume.aboard || segments[segmentIndex].transit)) { "Invalid transit progress" }
    }
    phase = if (resume?.aboard == true) "ride" else startingPhase()
  }

  fun checkpoint(): TransitCheckpoint? = segments.getOrNull(segmentIndex)?.let {
    TransitCheckpoint(it.first.index, phase == "ride" || phase == "alight")
  }

  fun snapshot(): TransitUpdate = update()

  /** GPS loss suspends advisory proximity; manual confirmations stay available. */
  fun positionLost(): TransitUpdate {
    position = null
    if (phase == "alight") phase = "ride"
    return update()
  }

  fun onLocation(latitude: Double, longitude: Double, accuracyMeters: Double): TransitUpdate {
    if (!NavigationGeometry.valid(latitude, longitude) || FixPolicy.problem(0, accuracyMeters, true, accuracyLimitMeters) != null) {
      return positionLost()
    }
    position = Point(latitude, longitude)
    accuracy = accuracyMeters
    if (phase == "complete") return update()
    val segment = segments[segmentIndex]
    val targetDistance = distance(target())
    // Endpoint proximity cannot distinguish completion from an early pass around a loop.
    // Keep manual controls available and omit automatic end cues for this ambiguous case.
    val canPromptEnd = !segment.ambiguousEnd
    var announcement: String? = null
    if (targetDistance != null) {
      val confidentlyNear = targetDistance + accuracy <= 75
      if (phase == "alight" && !confidentlyNear) phase = "ride"
      when (phase) {
        "board" -> if (confidentlyNear) announcement = once("board-near", boardingInstruction(segment, near = true))
        "walk", "transfer" -> if (confidentlyNear && canPromptEnd) announcement = once("walk-near", "Sei vicino a ${segment.last.to}. Controlla l’accesso e conferma quando hai completato il tratto a piedi.")
        "ride", "alight" -> if (canPromptEnd) {
          if (confidentlyNear) {
            phase = "alight"
            // A first fix at the stop can skip the outer ring. Do not announce it on the way out.
            announced.add("$segmentIndex:alight-approach")
            announcement = once("alight-near", "Sei vicino alla fermata ${segment.last.to}. Verifica il nome della fermata prima di scendere. Poi conferma la discesa.")
          } else if (targetDistance + accuracy <= 300) {
            // One position gives proximity, not the vehicle's direction or the next stop.
            announcement = once("alight-approach", "La fermata ${segment.last.to} è entro 300 metri in linea d’aria. Verifica gli annunci del mezzo.")
          }
        }
      }
    }
    if (announcement == null) announcement = once("initial", instruction())
    else announced.add("$segmentIndex:initial")
    return update(announcement)
  }

  fun confirm(action: String): TransitUpdate {
    if (action == "undo") {
      val previous = undo ?: return update()
      segmentIndex = segments.indexOfFirst { it.first.index == previous.legIndex }
      phase = if (previous.aboard) "ride" else startingPhase()
      lastConfirmation = null
      undo = null
      announced.add("$segmentIndex:initial")
      return update(instruction())
    }
    val allowed = when (phase) {
      "board" -> "board"
      "ride", "alight" -> "alight"
      "walk", "transfer" -> "walk-complete"
      else -> null
    }
    if (action != allowed) return update()
    val now = nowMs()
    val previous = lastConfirmation
    if (previous != null && previous.first == action && now - previous.second in 0..999) return update()
    undo = checkpoint()
    lastConfirmation = action to now
    if (action == "board") {
      phase = "ride"
      announced.remove("$segmentIndex:initial")
    } else {
      segmentIndex += 1
      phase = if (segmentIndex == segments.size) "complete" else startingPhase()
    }
    if (phase == "complete") undo = null
    val announcement = instruction()
    announced.add("$segmentIndex:initial")
    return update(announcement)
  }

  private fun startingPhase(): String = when {
    segments[segmentIndex].transit -> "board"
    segmentIndex > 0 && segments.take(segmentIndex).any { it.transit } && segments.drop(segmentIndex + 1).any { it.transit } -> "transfer"
    else -> "walk"
  }

  private fun instruction(): String {
    if (phase == "complete") return "Viaggio completato"
    val segment = segments[segmentIndex]
    return when (phase) {
      "board" -> boardingInstruction(segment)
      "ride" -> "Resta a bordo fino a ${segment.last.to}. Conferma dopo essere sceso."
      "alight" -> "Fermata ${segment.last.to} vicina. Verifica la fermata e conferma dopo essere sceso."
      else -> {
        val target = if (segment.last.to.equals("Destinazione", ignoreCase = true)) "la destinazione" else segment.last.to
        // Even a continuous MATO line can end between tracks. It does not identify a safe entrance.
        val trace = if (segment.hasWalkTrace) "Traccia indicativa, senza indicazioni di svolta."
        else "Traccia non disponibile."
        "Raggiungi $target a piedi. $trace Segui la segnaletica sul posto."
      }
    }
  }

  private fun boardingInstruction(segment: Segment, near: Boolean = false): String {
    val leg = segment.first
    val service = (leg.line?.let { "la linea $it" } ?: "il mezzo previsto") +
      (leg.headsign?.let { ", direzione $it" } ?: "")
    val stop = if (near) "Sei vicino a ${leg.from}." else "Fermata ${leg.from}."
    // The local plan cannot tell whether a late service is still available.
    if (leg.departure < nowMs() - 60_000) {
      return "$stop L’orario previsto è passato. Verifica se puoi ancora prendere $service. Conferma solo a bordo."
    }
    // The local checkpoint does not receive cancellations from the on-screen stop board.
    return "$stop Il percorso prevede $service. Verifica linea e direzione e conferma solo dopo essere salito."
  }

  private fun nextInstruction(): String? {
    if (phase == "complete") return null
    val segment = segments[segmentIndex]
    if (segment.legs.size > 1 && phase in setOf("board", "ride", "alight")) {
      return "Il viaggio prosegue sullo stesso mezzo${if (segment.lines.isEmpty()) "" else ": ${segment.lines.joinToString(" → ")}"}. Resta a bordo fino a ${segment.last.to}."
    }
    if (phase in setOf("ride", "alight") && segment.ambiguousEnd) {
      return "Il percorso può passare vicino alla fermata prima dell’arrivo: verifica gli annunci del mezzo e conferma dopo essere sceso."
    }
    if (phase == "board") return "Discesa prevista a ${segment.last.to}."
    val next = segments.getOrNull(segmentIndex + 1) ?: return if (phase in setOf("ride", "alight")) "Conferma la discesa per completare il viaggio." else "Conferma l’arrivo per completare il viaggio."
    return if (next.transit) "Poi ${next.first.line?.let { "linea $it" } ?: "mezzo previsto"} a ${next.first.from}."
      else "Poi raggiungi ${next.last.to} a piedi."
  }

  private fun update(announcement: String? = null): TransitUpdate {
    val complete = phase == "complete"
    val segment = segments[segmentIndex.coerceAtMost(segments.lastIndex)]
    val boarding = phase == "board"
    val alighting = phase == "ride" || phase == "alight"
    val walking = phase == "walk" || phase == "transfer"
    val transit = linkedMapOf<String, Any?>(
      "phase" to phase, "legIndex" to segment.first.index, "legCount" to legCount,
      "sourceLegIndices" to segment.legs.map { it.index },
      "line" to segment.lines.takeIf { it.isNotEmpty() }?.joinToString(" → "),
      "headsign" to segment.first.headsign, "from" to segment.first.from, "to" to segment.last.to,
      "departureAt" to segment.first.departure, "arrivalAt" to segment.last.arrival,
      "timingStatus" to segment.timing, "fetchedAt" to fetchedAt, "source" to source,
      // Planned journey end and the next boarding still ahead, so an expired or missed service is
      // flagged during access walking too, not only while boarding.
      "journeyArrivalAt" to segments.last().last.arrival, "nextBoardingAt" to nextBoardingAt(),
      "canUndo" to (undo != null),
      "canConfirmBoarding" to boarding, "canConfirmAlighting" to alighting, "canConfirmWalking" to walking,
      "confirmation" to when { boarding -> "board"; alighting -> "alight"; walking -> "walk-complete"; else -> null },
      "proximityAvailable" to (!complete && target() != null && (boarding || !segment.ambiguousEnd)),
    )
    val fields = linkedMapOf<String, Any?>("instruction" to instruction(), "nextInstruction" to nextInstruction(), "transit" to transit)
    // This is direct GPS-to-stop distance, not a turn distance or route-matched progress.
    fields["distanceToManeuverMeters"] = if (complete) null else distance(target())
    return TransitUpdate(fields, announcement, complete)
  }

  /** Next boarding still ahead; while aboard, the following connection (so a missed transfer is flagged). */
  fun nextBoardingAt(): Long? = when (phase) {
    "complete" -> null
    "ride", "alight" -> segments.drop(segmentIndex + 1).firstOrNull { it.transit }?.first?.departure
    else -> segments.drop(segmentIndex).firstOrNull { it.transit }?.first?.departure
  }
  val journeyArrivalAt: Long get() = segments.last().last.arrival

  private fun target(): Point? = if (phase == "complete") null else segments[segmentIndex].let {
    if (phase == "board") it.first.start else it.last.end
  }
  private fun once(key: String, text: String): String? = if (announced.add("$segmentIndex:$key")) text else null
  private fun ambiguousEndpoint(legs: List<Leg>): Boolean {
    val end = legs.last().end ?: return false
    val start = legs.first().start
    if (start != null) {
      val direct = distance(start, end)
      if (direct < 350 && legs.sumOf { it.distance } > maxOf(300.0, direct * 2 + 100)) return true
    }
    var closestNearApproach = Double.POSITIVE_INFINITY
    fun observe(proximity: Double): Boolean {
      // A meaningful move away after entering the cue area establishes an earlier visit.
      // An ordinary bend that keeps approaching the stop must not disable its cues.
      if (proximity > closestNearApproach + 75) return true
      if (proximity <= 300) closestNearApproach = minOf(closestNearApproach, proximity)
      return false
    }
    for (leg in legs) {
      leg.geometry.firstOrNull()?.let { if (observe(distance(it, end))) return true }
      for (index in 1 until leg.geometry.size) {
        val from = leg.geometry[index - 1]
        val to = leg.geometry[index]
        val length = distance(from, to)
        // Inspect the continuous edge's minimum before its endpoint: a near pass can occur
        // between vertices. Adding points on the same edge does not create a new visit.
        if (observe(closestDistanceToEdge(end, from, to, length))) return true
        if (observe(distance(to, end))) return true
      }
      // Do not invent an edge connecting disjoint or missing provider leg geometries.
    }
    return false
  }

  /** Minimum great-circle distance to a provider geometry edge, including its endpoints. */
  private fun closestDistanceToEdge(target: Point, from: Point, to: Point, length: Double): Double {
    val fromDistance = distance(from, target)
    val toDistance = distance(to, target)
    if (length < 0.001) return toDistance
    val radius = 6_371_000.0
    val angle = bearing(from, target) - bearing(from, to)
    val angularDistance = fromDistance / radius
    val along = atan2(sin(angularDistance) * cos(angle), cos(angularDistance)) * radius
    if (along <= 0) return fromDistance
    if (along >= length) return toDistance
    return abs(asin((sin(angularDistance) * sin(angle)).coerceIn(-1.0, 1.0))) * radius
  }

  private fun bearing(from: Point, to: Point): Double {
    val fromLat = Math.toRadians(from.latitude)
    val toLat = Math.toRadians(to.latitude)
    val longitudeDelta = Math.toRadians(to.longitude - from.longitude)
    return atan2(sin(longitudeDelta) * cos(toLat),
      cos(fromLat) * sin(toLat) - sin(fromLat) * cos(toLat) * cos(longitudeDelta))
  }
  private fun distance(point: Point?): Double? = point?.let { target -> position?.let { distance(it, target) } }
  private fun distance(from: Point, to: Point) = NavigationGeometry.distance(from.latitude, from.longitude, to.latitude, to.longitude)

  private fun number(value: Any?): Double = (value as? Number)?.toDouble()?.takeIf { it.isFinite() }
    ?: throw IllegalArgumentException("Invalid transit number")
  private fun text(value: Any?, limit: Int = 300): String {
    val result = (value as? String)?.trim()
    require(!result.isNullOrEmpty() && result.length <= limit && result.none { it.isISOControl() }) { "Invalid transit text" }
    return result
  }
  private fun optionalText(value: Any?): String? = if (value == null) null else text(value)
  private fun point(value: Any?): Point? {
    if (value == null) return null
    val map = value as? Map<*, *> ?: throw IllegalArgumentException("Invalid transit point")
    val latitude = number(map["latitude"])
    val longitude = number(map["longitude"])
    require(NavigationGeometry.valid(latitude, longitude)) { "Invalid transit coordinate" }
    return Point(latitude, longitude)
  }
  private fun stopPoint(value: Any?): Point? {
    if (value == null) return null
    val stop = value as? Map<*, *> ?: throw IllegalArgumentException("Invalid transit stop")
    return point(stop["coordinate"])
  }
}
