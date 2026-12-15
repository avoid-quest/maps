package quest.avoid.maps.navigation

import org.junit.Assert.*
import org.junit.Test

class TransitJourneyEngineTest {
  private var now = 1_800_000_000_000L
  private val origin = coordinate(45.0)
  private val stop = coordinate(45.005)
  private val destination = coordinate(45.01)
  private fun coordinate(latitude: Double, longitude: Double = 7.0) = mapOf("latitude" to latitude, "longitude" to longitude)
  private fun leg(index: Int, transit: Boolean, from: Map<String, Double> = origin, to: Map<String, Double> = destination): Map<String, Any?> = mapOf(
    "mode" to if (transit) "bus" else "walk", "transitLeg" to transit, "interlineWithPreviousLeg" to false,
    "from" to "Fermata $index", "to" to "Fermata ${index + 1}", "line" to if (transit) "4" else null,
    "geometry" to listOf(from, to), "distanceMeters" to 1_200.0,
    "durationSeconds" to 600.0, "departureAt" to now + index * 600_000, "arrivalAt" to now + (index + 1) * 600_000,
    "timingStatus" to if (transit) "scheduled" else "unknown",
  )
  private fun plan(vararg legs: Map<String, Any?>): Map<String, Any?> = mapOf(
    "mode" to "transit", "source" to "MATO / 5T", "fetchedAt" to now, "legs" to legs.toList(),
  )
  private fun engine(vararg legs: Map<String, Any?>) = TransitJourneyEngine(plan(*legs)) { now }
  private fun transit(update: TransitUpdate) = update.fields["transit"] as Map<*, *>
  private fun phase(update: TransitUpdate) = transit(update)["phase"]

  @Test fun explicitProgressSurvivesInterruptionsButPositionAndProximityDoNot() {
    val plan = plan(leg(0, false), leg(1, true), leg(2, false), leg(3, true), leg(4, false))
    var engine = TransitJourneyEngine(plan) { now }
    for ((confirmation, expected) in listOf(
      "walk-complete" to "board", "board" to "ride", "alight" to "transfer",
      "walk-complete" to "board", "board" to "ride", "alight" to "walk",
    )) {
      engine.confirm(confirmation)
      if (expected == "ride") {
        assertEquals("alight", phase(engine.onLocation(45.01, 7.0, 5.0)))
        assertEquals("ride", phase(engine.positionLost()))
        assertEquals("alight", phase(engine.onLocation(45.01, 7.0, 5.0)))
      }
      engine = TransitJourneyEngine(plan, resume = engine.checkpoint()) { now }
      assertEquals(expected, phase(engine.snapshot()))
      assertNull(engine.snapshot().fields["distanceToManeuverMeters"])
    }
    assertTrue(engine.confirm("walk-complete").completed)
    assertNull(engine.checkpoint())
  }

  @Test fun resumeRejectsInvalidCheckpointsAndKeepsSameVehicleLegsTogether() {
    val plan = plan(leg(0, false), leg(1, true), leg(2, true) + ("interlineWithPreviousLeg" to true))
    listOf(TransitCheckpoint(0, true), TransitCheckpoint(2, false), TransitCheckpoint(3, true), TransitCheckpoint(-1, false)).forEach { checkpoint ->
      assertThrows(IllegalArgumentException::class.java) { TransitJourneyEngine(plan, resume = checkpoint) { now } }
    }
    val resumed = TransitJourneyEngine(plan, resume = TransitCheckpoint(1, true)) { now }
    assertEquals("ride", phase(resumed.snapshot()))
    assertEquals(listOf(1, 2), transit(resumed.snapshot())["sourceLegIndices"])
    assertTrue(resumed.confirm("alight").completed)
  }

  @Test fun undoRestoresOnlyTheLastConfirmationAndNeverReopensACompletedJourney() {
    val engine = engine(leg(0, false), leg(1, true), leg(2, false))
    assertEquals(false, transit(engine.snapshot())["canUndo"])
    engine.confirm("walk-complete")
    assertEquals(true, transit(engine.snapshot())["canUndo"])
    assertEquals("walk", phase(engine.confirm("undo")))
    assertEquals(false, transit(engine.snapshot())["canUndo"])
    engine.confirm("walk-complete")
    engine.confirm("board")
    assertEquals("board", phase(engine.confirm("undo")))
    assertEquals("board", phase(engine.confirm("undo")))
    engine.confirm("board")
    engine.confirm("alight")
    assertEquals("ride", phase(engine.confirm("undo")))
    assertEquals(TransitCheckpoint(1, true), engine.checkpoint())
    engine.confirm("alight")
    assertTrue(engine.confirm("walk-complete").completed)
    assertTrue(engine.confirm("undo").completed)
  }

  @Test fun proximityCannotBoardAlightOrCompleteWalking() {
    val engine = engine(leg(0, false, origin, stop), leg(1, true, stop, destination))
    assertEquals("walk", phase(engine.snapshot()))
    val nearWalk = engine.onLocation(45.005, 7.0, 5.0)
    assertEquals("walk", phase(nearWalk))
    assertTrue(nearWalk.announcement!!.contains("vicino"))
    assertFalse(nearWalk.completed)
    assertEquals("walk", phase(engine.confirm("board")))
    assertEquals("board", phase(engine.confirm("walk-complete")))
    repeat(4) { assertEquals("board", phase(engine.onLocation(45.005, 7.0, 5.0))) }
    assertEquals("ride", phase(engine.confirm("board")))
    val nearAlight = engine.onLocation(45.01, 7.0, 5.0)
    assertEquals("alight", phase(nearAlight))
    assertFalse(nearAlight.completed)
    assertNull(engine.onLocation(45.01, 7.0, 5.0).announcement)
    assertTrue(engine.confirm("alight").completed)
    assertNull(engine.confirm("alight").announcement)
  }

  @Test fun walkingWithoutATraceDoesNotDirectTheRiderToAnImaginaryMapPath() {
    val walk = leg(0, false)
    for (geometry in listOf(emptyList(), listOf(origin), listOf(origin, origin))) {
      val noTrace = engine(walk + ("geometry" to geometry), leg(1, true))
      assertTrue(noTrace.snapshot().fields["instruction"].toString().contains("Traccia non disponibile"))
    }
    val traced = engine(walk, leg(1, true))
    assertTrue(traced.snapshot().fields["instruction"].toString().contains("senza indicazioni di svolta"))
    val lastWalk = engine(leg(0, true), leg(1, false) + ("to" to "Destinazione"))
    lastWalk.confirm("board")
    assertTrue(lastWalk.confirm("alight").announcement!!.startsWith("Raggiungi la destinazione a piedi."))
  }

  @Test fun walkingTransfersAreIndicativeEvenWithTwoValidGeometryPoints() {
    val transfer = leg(1, false) + mapOf("distanceMeters" to 86.0, "to" to "TORINO LINGOTTO")
    val journey = engine(leg(0, true), transfer, leg(2, true))
    journey.confirm("board")
    val change = journey.confirm("alight")
    assertEquals("transfer", phase(change))
    assertEquals(change.announcement, change.fields["instruction"])
    assertTrue(change.announcement!!.contains("TORINO LINGOTTO"))
    assertTrue(change.announcement.contains("Traccia indicativa"))
    assertTrue(change.announcement.contains("segnaletica"))
    assertFalse(change.announcement.contains("Segui la traccia"))
    assertEquals("transfer", phase(journey.onLocation(45.01, 7.0, 5.0)))
    assertEquals("board", phase(journey.confirm("walk-complete")))
  }

  @Test fun aMissedConnectionPromptsVerificationWithoutAssumingThatTheVehicleHasGone() {
    val journey = engine(leg(0, true), leg(1, false), leg(2, true) + ("headsign" to "Falchera"))
    journey.confirm("board")
    journey.confirm("alight")
    now += 1_260_001
    val missed = journey.confirm("walk-complete")
    assertTrue(missed.announcement!!.contains("orario previsto"))
    assertTrue(missed.announcement.contains("Verifica"))
    assertTrue(missed.announcement.contains("linea 4, direzione Falchera"))
    val nearby = journey.onLocation(45.0, 7.0, 5.0)
    assertEquals("board", phase(nearby))
    assertTrue(nearby.announcement!!.contains("orario previsto"))
    assertFalse(nearby.announcement.contains("Prendi"))
    assertEquals("ride", phase(journey.confirm("board")))
  }

  @Test fun missingGeometryAndPoorGpsStillAllowHonestManualProgress() {
    val engine = engine(leg(0, true) + ("geometry" to emptyList<Any>()))
    assertEquals(false, transit(engine.snapshot())["proximityAvailable"])
    assertNull(engine.snapshot().fields["distanceToManeuverMeters"])
    assertEquals("ride", phase(engine.confirm("board")))
    listOf(Double.NaN, 0.0, 50.1).forEach { accuracy ->
      val update = engine.onLocation(45.01, 7.0, accuracy)
      assertEquals("ride", phase(update))
      assertNull(update.announcement)
      assertFalse(update.completed)
    }
    assertEquals("ride", phase(engine.onLocation(Double.NaN, 7.0, 5.0)))
    assertTrue(engine.confirm("alight").completed)
  }

  @Test fun approachingStopIsDeduplicatedAndUsesAccuracyBound() {
    val engine = engine(leg(0, true))
    engine.onLocation(45.0, 7.0, 5.0)
    engine.confirm("board")
    val approach = engine.onLocation(45.008, 7.0, 5.0)
    assertTrue(approach.announcement!!.contains("300 metri in linea d’aria"))
    assertFalse(approach.announcement.contains("avvicinando"))
    assertNull(engine.onLocation(45.008, 7.0, 5.0).announcement)
    assertEquals("ride", phase(engine.onLocation(45.0095, 7.0, 35.0)))
    val coarse = engine.onLocation(45.0095, 7.0, 50.0)
    assertEquals("ride", phase(coarse))
    // Accepted at the 50 m bound: proximity is computed (a rejected fix would clear it).
    assertNotNull(coarse.fields["distanceToManeuverMeters"])
    assertNull(engine.onLocation(45.0095, 7.0, 50.1).fields["distanceToManeuverMeters"])
    assertEquals("alight", phase(engine.onLocation(45.0095, 7.0, 5.0)))
  }

  @Test fun aNearCueCannotBeFollowedByAnEarlierApproachCueAfterAPassOrSignalLoss() {
    val engine = engine(leg(0, true))
    engine.confirm("board")
    val near = engine.onLocation(45.01, 7.0, 5.0)
    assertEquals("alight", phase(near))
    assertTrue(near.announcement!!.contains("vicino"))
    val past = engine.onLocation(45.012, 7.0, 5.0)
    assertEquals("ride", phase(past))
    assertNull(past.announcement)
    engine.positionLost()
    assertNull(engine.onLocation(45.012, 7.0, 5.0).announcement)
    assertNull(engine.onLocation(45.01, 7.0, 5.0).announcement)
    assertTrue(engine.confirm("alight").completed)
  }

  @Test fun firstFixNearBoardingStopSpeaksTheSelectedLineAndDirection() {
    val engine = engine(leg(0, true) + ("headsign" to "Falchera"))
    val near = engine.onLocation(45.0, 7.0, 5.0)
    assertEquals("board", phase(near))
    assertEquals(true, transit(near)["canConfirmBoarding"])
    assertTrue(near.announcement!!.contains("Fermata 0"))
    assertTrue(near.announcement.contains("linea 4"))
    assertTrue(near.announcement.contains("direzione Falchera"))
    assertFalse(near.announcement.contains("Prendi"))
    assertTrue(near.announcement.contains("conferma solo dopo essere salito"))
    assertNull(engine.onLocation(45.0, 7.0, 5.0).announcement)
    assertEquals("ride", phase(engine.confirm("board")))
  }

  @Test fun boardingProximityKeepsMissingServiceFactsExplicitWithoutInventingThem() {
    val engine = engine(leg(0, true) + mapOf("line" to null, "headsign" to null))
    val near = engine.onLocation(45.0, 7.0, 5.0)
    assertEquals("board", phase(near))
    assertTrue(near.announcement!!.contains("il mezzo previsto"))
    assertTrue(near.announcement.contains("Verifica linea e direzione"))
    assertFalse(near.announcement.contains("null"))
    assertNull(engine.onLocation(45.0, 7.0, 5.0).announcement)
  }

  @Test fun coincidentLoopEndpointsDoNotProduceImmediateGetOffCue() {
    val engine = engine(leg(0, true, origin, origin))
    engine.onLocation(45.0, 7.0, 5.0)
    engine.confirm("board")
    repeat(5) {
      val update = engine.onLocation(45.0, 7.0, 5.0)
      assertEquals("ride", phase(update))
      assertNull(update.announcement)
    }
    engine.onLocation(45.005, 7.0, 5.0)
    val earlyPass = engine.onLocation(45.0, 7.0, 5.0)
    assertEquals("ride", phase(earlyPass))
    assertNull(earlyPass.announcement)
    assertEquals(false, transit(earlyPass)["proximityAvailable"])
    assertTrue(engine.confirm("alight").completed)
  }

  @Test fun explicitInterlineKeepsOneBoardingButIndependentSameLineRequiresTransfer() {
    val through = engine(leg(0, true, origin, stop), leg(1, true, stop, destination) + mapOf("interlineWithPreviousLeg" to true, "line" to "10", "timingStatus" to "unknown"))
    val snapshot = through.snapshot()
    assertEquals(listOf(0, 1), transit(snapshot)["sourceLegIndices"])
    assertEquals("unknown", transit(snapshot)["timingStatus"])
    assertTrue(snapshot.fields["nextInstruction"].toString().contains("stesso mezzo"))
    through.confirm("board")
    assertEquals("ride", phase(through.onLocation(45.005, 7.0, 5.0)))
    assertTrue(through.confirm("alight").completed)

    val separate = engine(leg(0, true, origin, stop), leg(1, true, stop, destination))
    separate.confirm("board")
    val transfer = separate.confirm("alight")
    assertFalse(transfer.completed)
    assertEquals("board", phase(transfer))
    assertEquals(1, transit(transfer)["legIndex"])
  }

  @Test fun walkingTransferRemainsManualAndPreservesScheduleMetadata() {
    val engine = engine(leg(0, true), leg(1, false), leg(2, true))
    engine.confirm("board")
    val transfer = engine.confirm("alight")
    assertEquals("transfer", phase(transfer))
    assertEquals(true, transit(transfer)["canConfirmWalking"])
    assertEquals(now, transit(transfer)["fetchedAt"])
    assertEquals(now + 600_000, transit(transfer)["departureAt"])
    now += 3_600_000
    assertEquals("transfer", phase(engine.snapshot()))
    assertEquals("board", phase(engine.confirm("walk-complete")))
  }

  @Test fun invalidPlansFailClosedIncludingCancelledLaterInterlineLeg() {
    val valid = plan(leg(0, true))
    val invalid = listOf(
      valid + ("fetchedAt" to 0L), valid + ("fetchedAt" to now + 1),
      valid + ("legs" to emptyList<Any>()), valid + ("legs" to List(65) { leg(0, true) }),
      plan(leg(0, true) + ("timingStatus" to "cancelled")),
      plan(leg(0, true) + ("geometry" to listOf(coordinate(91.0)))),
      plan(leg(0, true) + ("distanceMeters" to Double.NaN)),
      plan(leg(0, true) + ("arrivalAt" to now - 1)),
      plan(leg(0, true), leg(1, true) + mapOf("interlineWithPreviousLeg" to true, "timingStatus" to "cancelled")),
      plan(leg(0, false), leg(1, true) + ("interlineWithPreviousLeg" to true)),
    )
    invalid.forEach { candidate ->
      assertThrows(IllegalArgumentException::class.java) { TransitJourneyEngine(candidate) { now } }
    }
    TransitJourneyEngine(valid + ("fetchedAt" to now - 120_000)) { now }
  }

  @Test fun agedPlanStartsWithItsConsultationAgeForManualFollowing() {
    // Product decision: plan age is shown with a refresh offer; it never blocks following.
    val aged = TransitJourneyEngine(plan(leg(0, true)) + ("fetchedAt" to now - 3_600_000)) { now }
    assertEquals(now - 3_600_000, transit(aged.snapshot())["fetchedAt"])
    assertEquals("board", phase(aged.snapshot()))
  }

  @Test fun passedItineraryTimesRemainManuallyFollowable() {
    // Passed times are advisory (shown in the interface); only cancellation requires replanning.
    val expired = leg(0, false) + mapOf("departureAt" to now - 720_001, "arrivalAt" to now - 120_001)
    assertEquals("walk", phase(engine(expired).snapshot()))
  }

  @Test fun earlierVisitToFinalStopSuppressesCuesEvenWhenBoardingIsFarAway() {
    val route = leg(0, true) + ("geometry" to listOf(origin, destination, coordinate(45.02), destination))
    assertAmbiguousEndRemainsManual(engine(route))
  }

  @Test fun earlierNearPassBetweenGeometryVerticesSuppressesCues() {
    // The first edge passes about 40 m from the final stop; neither vertex is nearby.
    val route = leg(0, true) + ("geometry" to listOf(
      coordinate(45.0, 7.0005), coordinate(45.02, 7.0005), coordinate(45.02, 7.02), destination,
    ))
    assertAmbiguousEndRemainsManual(engine(route))
  }

  @Test fun explicitInterlineChecksGeometryAcrossAllGroupedLegs() {
    val beyond = coordinate(45.02)
    val first = leg(0, true, origin, beyond) + ("geometry" to listOf(origin, destination, beyond))
    val second = leg(1, true, beyond, destination) + ("interlineWithPreviousLeg" to true)
    val engine = engine(first, second)
    assertEquals(listOf(0, 1), transit(engine.snapshot())["sourceLegIndices"])
    assertAmbiguousEndRemainsManual(engine)
  }

  @Test fun ordinaryGeometryWithSeveralVerticesKeepsNearbyStopCues() {
    val route = leg(0, true) + ("geometry" to listOf(
      origin, coordinate(45.004), coordinate(45.008), coordinate(45.009), coordinate(45.0095), destination,
    ))
    val engine = engine(route)
    engine.confirm("board")
    assertEquals(true, transit(engine.snapshot())["proximityAvailable"])
    assertTrue(engine.onLocation(45.008, 7.0, 5.0).announcement!!.contains("300 metri"))
    assertEquals("alight", phase(engine.onLocation(45.01, 7.0, 5.0)))
  }

  @Test fun monotonicBendKeepsCuesWhenItsGeometryIsDensified() {
    val a = coordinate(45.00359729, 7.00254367)
    val b = coordinate(45.00179864, 7.00254367)
    val c = coordinate(45.0, 7.00254367)
    val end = coordinate(45.0, 7.0)
    for (geometry in listOf(listOf(a, c, end), listOf(a, b, c, end))) {
      val engine = engine(leg(0, true, a, end) + mapOf("geometry" to geometry, "distanceMeters" to 600.0))
      engine.confirm("board")
      assertEquals(true, transit(engine.snapshot())["proximityAvailable"])
      val approaching = engine.onLocation(b.getValue("latitude"), b.getValue("longitude"), 5.0)
      assertEquals("ride", phase(approaching))
      assertTrue(approaching.announcement!!.contains("300 metri"))
      assertEquals("alight", phase(engine.onLocation(45.0, 7.0, 5.0)))
      assertTrue(engine.confirm("alight").completed)
    }
  }

  @Test fun earlierNearPassRemainsAmbiguousWhenGeometryIsDensified() {
    val a = coordinate(45.0, 7.0005)
    val near = coordinate(45.01, 7.0005)
    val beyond = coordinate(45.02, 7.0005)
    val turn = coordinate(45.02, 7.02)
    for (geometry in listOf(listOf(a, beyond, turn, destination), listOf(a, near, beyond, turn, destination))) {
      assertAmbiguousEndRemainsManual(engine(leg(0, true) + ("geometry" to geometry)))
    }
  }

  @Test fun walkingExposesJourneyEndAndNextBoardingSoExpiredPlansAreFlagged() {
    val walk = leg(0, false, origin, stop) + mapOf("departureAt" to now - 7_200_000, "arrivalAt" to now - 6_600_000)
    val bus = leg(1, true, stop, destination) + mapOf("departureAt" to now - 6_600_000, "arrivalAt" to now - 6_000_000)
    val expired = engine(walk, bus)
    val timing = transit(expired.snapshot())
    assertEquals("walk", timing["phase"])
    assertEquals(now - 6_000_000, timing["journeyArrivalAt"])
    assertEquals(now - 6_600_000, timing["nextBoardingAt"])
    expired.confirm("walk-complete"); expired.confirm("board")
    assertNull(transit(expired.snapshot())["nextBoardingAt"])
  }

  @Test fun ridingExposesTheNextConnectionSoAMissedTransferIsFlagged() {
    val first = leg(0, true, origin, stop) + mapOf("departureAt" to now - 1_200_000, "arrivalAt" to now - 600_000)
    val walk = leg(1, false, stop, stop) + mapOf("departureAt" to now - 600_000, "arrivalAt" to now - 300_000, "durationSeconds" to 300.0)
    val second = leg(2, true, stop, destination) + mapOf("departureAt" to now - 300_000, "arrivalAt" to now + 300_000)
    val journey = engine(first, walk, second)
    journey.confirm("board")
    assertEquals("ride", phase(journey.snapshot()))
    assertEquals(now - 300_000, transit(journey.snapshot())["nextBoardingAt"])
  }

  @Test fun newStartsRecheckTheFirstVehicleAfterPermissionWaitWithoutInvalidatingAnActiveRide() {
    val access = leg(0, false)
    for (status in listOf("scheduled", "prediction")) {
      val first = leg(1, true) + mapOf("timingStatus" to status, "scheduledDepartureAt" to now)
      val plan = plan(access, first, leg(2, false), leg(3, true))
      assertTrue(firstBoardingAvailable(plan, now + 660_000))
      assertFalse(firstBoardingAvailable(plan, now + 660_001))
      val active = TransitJourneyEngine(plan) { now }
      active.confirm("walk-complete")
      active.confirm("board")
      val resumed = TransitJourneyEngine(plan, resume = active.checkpoint()) { now + 660_001 }
      assertEquals("ride", phase(resumed.snapshot()))
      assertEquals(now + 1_800_000, resumed.nextBoardingAt())
    }
    assertFalse(firstBoardingAvailable(plan(access), now))
    assertFalse(firstBoardingAvailable(plan(leg(0, true) - "departureAt"), now))
  }

  @Test fun departedServiceCanResumeButCancelledServiceStillRequiresReplanning() {
    val departed = leg(0, true) + mapOf(
      "departureAt" to now - 1_200_000, "arrivalAt" to now + 600_000, "durationSeconds" to 1_800.0,
    )
    val checkpoint = TransitCheckpoint(0, true)
    assertEquals("ride", phase(TransitJourneyEngine(plan(departed), resume = checkpoint) { now }.snapshot()))
    assertEquals("ride", phase(TransitJourneyEngine(plan(departed + ("timingStatus" to "prediction")), resume = checkpoint) { now }.snapshot()))
    assertThrows(IllegalArgumentException::class.java) { engine(departed + ("timingStatus" to "cancelled")) }
  }

  @Test fun firstBoardingAcceptsScheduledAndPredictedFutureTimesWithClockSkew() {
    val future = leg(0, true) + mapOf("departureAt" to now + 300_000, "arrivalAt" to now + 900_000)
    for (status in listOf("scheduled", "prediction")) {
      val snapshot = engine(future + ("timingStatus" to status)).snapshot()
      assertEquals("board", phase(snapshot))
      assertEquals(status, transit(snapshot)["timingStatus"])
      assertEquals(now + 300_000, transit(snapshot)["departureAt"])
    }
    val departed = leg(0, true) + mapOf("departureAt" to now - 600_000, "arrivalAt" to now)
    assertEquals(now - 600_000, transit(engine(departed).snapshot())["departureAt"])
  }

  @Test fun followingDoesNotAssumeTheRiderIsAtTheOrigin() {
    // No origin gate: the rider may already be partway along the access walk.
    val walk = leg(0, false, origin, stop) + mapOf("departureAt" to now - 300_000, "arrivalAt" to now + 300_000)
    val connection = leg(1, true, stop, destination) + mapOf("departureAt" to now + 300_000, "arrivalAt" to now + 900_000)
    assertEquals("walk", phase(engine(walk, connection).snapshot()))
  }

  @Test fun positionLossSuspendsProximityButKeepsConfirmations() {
    val engine = engine(leg(0, false, origin, stop), leg(1, true, stop, destination))
    assertNotNull(engine.onLocation(45.004, 7.0, 5.0).fields["distanceToManeuverMeters"])
    val lost = engine.positionLost()
    assertNull(lost.fields["distanceToManeuverMeters"])
    assertEquals(true, transit(lost)["canConfirmWalking"])
    assertEquals("board", phase(engine.confirm("walk-complete")))
  }

  private fun assertAmbiguousEndRemainsManual(engine: TransitJourneyEngine) {
    engine.confirm("board")
    for (latitude in listOf(45.01, 45.02, 45.01)) {
      val update = engine.onLocation(latitude, 7.0, 5.0)
      assertEquals("ride", phase(update))
      assertNull(update.announcement)
      assertEquals(false, transit(update)["proximityAvailable"])
      assertEquals(true, transit(update)["canConfirmAlighting"])
    }
    assertEquals("ride", phase(engine.onLocation(Double.NaN, 7.0, 50.0)))
    assertTrue(engine.confirm("alight").completed)
  }
}
