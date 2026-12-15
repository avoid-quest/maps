package quest.avoid.maps.navigation

import org.junit.Assert.*
import org.junit.Test

class NavigationRecoveryTest {
  @Test fun `retrying GPS with a valid route never requires a provider round trip`() {
    val recovery = NavigationRecovery()
    recovery.requestRoadRetry(hasRoute = true, offRoute = false)
    assertFalse(recovery.manualRoutePending)
    recovery.requestRoadRetry(hasRoute = true, offRoute = true)
    assertTrue(recovery.manualRoutePending)
    recovery.routeRequested()
    recovery.roadFailed()
    recovery.requestRoadRetry(hasRoute = true, offRoute = false)
    assertTrue(recovery.manualRoutePending)
  }

  @Test fun `road failure blocks fix progress until explicit road retry`() {
    val recovery = NavigationRecovery()
    recovery.roadFailed()
    // This policy test covers the recovery latch, not runtime fix callbacks.
    assertTrue(recovery.roadRetryRequired)
    assertFalse(recovery.manualRoutePending)
    recovery.requestRoadRetry(hasRoute = false, offRoute = false)
    assertFalse(recovery.roadRetryRequired)
    assertTrue(recovery.manualRoutePending)
    recovery.routeRequested()
    assertFalse(recovery.manualRoutePending)
  }
  @Test fun `stopping a failed route discards both the error and any authorized retry`() {
    val recovery = NavigationRecovery()
    recovery.roadFailed()
    recovery.clear()
    assertFalse(recovery.roadRetryRequired)
    recovery.roadFailed()
    recovery.requestRoadRetry(hasRoute = false, offRoute = false)
    assertTrue(recovery.manualRoutePending)
    recovery.clear()
    assertFalse(recovery.manualRoutePending)
    assertFalse(recovery.roadRetryRequired)
  }
}
