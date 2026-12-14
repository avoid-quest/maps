package quest.avoid.maps.navigation

import org.junit.Assert.*
import org.junit.Test

class ProviderAvailabilityTest {
  @Test fun `a provider returning withdraws disabled once but cannot itself restore GPS confidence`() {
    val registered = mutableSetOf("gps", "fused")
    val enabled = registered.toMutableSet()
    var now = 1_000L
    val changes = mutableListOf<Boolean>()
    val gate = FixAdmission<String>(RoadGuidancePolicy.fix("car"), now)
    val signal = ProviderAvailability(registered, enabled::contains, { now * 1_000_000L }) { active ->
      changes.add(active)
      if (!active) gate.lose()
    }
    val accepted = FixAdmission.Outcome.ACCEPTED
    fun fix() = gate.onFix(now, now * 1_000_000L, 0, 5.0, true, "sample").outcome
    assertEquals(2, signal.refresh().size)
    assertTrue(signal.accepts("gps", 500_000_000L)) // a normal start can seed a fresh sample
    assertEquals(accepted, fix())
    enabled.remove("gps")
    signal.refresh("gps")
    assertFalse(signal.accepts("gps", 1_000_000_000L))
    assertTrue(signal.accepts("fused", 1_000_000_000L))
    assertTrue(changes.isEmpty())

    now = 2_000
    enabled.clear()
    signal.refresh("fused")
    signal.refresh("gps") // duplicate or late enablement while the providers are still disabled
    assertEquals(listOf(false), changes)
    assertFalse(gate.current(now))
    enabled.add("gps")
    assertFalse(signal.accepts("gps", 2_500_000_000L))
    now = 3_000
    signal.refresh("gps")
    signal.refresh("fused") // a late disablement cannot hide an enabled GPS provider
    assertEquals(listOf(false, true), changes)
    assertFalse(signal.accepts("gps", 2_999_999_999L))
    assertFalse(signal.accepts("fused", 3_000_000_000L))
    assertFalse(gate.current(now))
    assertTrue(signal.accepts("gps", 3_000_000_000L))
    assertEquals(FixAdmission.Outcome.RECOVERING, fix())
    assertFalse(gate.current(now))
    now += 1_000
    assertEquals(accepted, fix())
    assertTrue(gate.current(now))
  }

  @Test fun `late callbacks after Stop are ignored and Retry cannot seed a pre-outage position`() {
    val registered = mutableSetOf("gps")
    var enabled = false
    val changes = mutableListOf<Boolean>()
    val signal = ProviderAvailability(registered, { enabled }, { 10_000L }, changes::add)
    assertTrue(signal.refresh().isEmpty())
    assertEquals(listOf(false), changes)
    registered.clear()
    enabled = true
    signal.refresh("gps")
    assertFalse(signal.accepts("gps", 20_000L))
    assertEquals(listOf(false), changes)
    registered.add("gps")
    assertEquals(listOf("gps"), signal.refresh())
    assertFalse(signal.accepts("gps", 9_999L))
    assertTrue(signal.accepts("gps", 10_001L))
    assertFalse(signal.accepts("passive", 10_001L))
    assertEquals(listOf(false, true), changes)
  }
}
