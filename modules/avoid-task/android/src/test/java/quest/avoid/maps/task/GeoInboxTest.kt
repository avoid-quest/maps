package quest.avoid.maps.task

import android.content.Intent
import org.junit.Assert.*
import org.junit.Test

class GeoInboxTest {
  private val inbox = GeoInbox()

  @Test fun onlyFreshViewsAreDeliveredAndOnlyOnce() {
    val uri = "geo:45,7"
    assertTrue(inbox.offer(uri, false, 0, 100))
    assertFalse(inbox.offer("geo:0,0?q=x", false, Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY, 200))
    assertFalse(inbox.offer("geo:0,0?q=y", true, 0, 300))
    assertFalse(inbox.offer("https://example.org", false, 0, 400))
    assertFalse(inbox.offer(null, false, 0, 500))
    assertEquals(uri, inbox.take(600))
    assertNull(inbox.take(601))
  }

  @Test fun newestWinsAndAnExpiredOrOversizeValueCannotExposeAnEarlierPlace() {
    assertTrue(inbox.offer("geo:45,7", false, 0, 1))
    assertTrue(inbox.offer("geo:44,8", false, 0, 2))
    assertEquals("geo:44,8", inbox.take(3))
    assertTrue(inbox.offer("geo:45,7", false, 0, 4))
    assertNull(inbox.take(30_005))
    assertTrue(inbox.offer("geo:45,7", false, 0, 30_006))
    assertTrue(inbox.offer("geo:" + "x".repeat(1021), false, 0, 30_007))
    assertEquals("", inbox.take(30_008))
    assertNull(inbox.take(30_009))
  }
}
