package quest.avoid.maps.task

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class TaskSnapshotTest {
  @Test fun restoreOnceAndKeepTheViewThroughAnotherImmediateRecreation() {
    val first = TaskSnapshot(null)
    assertNull(first.takeRestored())
    first.stage("Caffè e tè")
    val second = TaskSnapshot(first.bytes)
    second.stage(null) // teardown from the previous React surface
    assertEquals("Caffè e tè", second.takeRestored())
    assertNull(second.takeRestored())
    val third = TaskSnapshot(second.bytes)
    assertEquals("Caffè e tè", third.takeRestored())
    third.stage("Nuova destinazione")
    assertEquals("Nuova destinazione", TaskSnapshot(third.bytes).takeRestored())
    third.stage(null)
    assertNull(TaskSnapshot(third.bytes).takeRestored())
  }

  @Test fun theLimitCountsUtf8BytesAndAnInvalidUpdateCannotReviveAnOlderTask() {
    val slot = TaskSnapshot(null)
    slot.takeRestored()
    val limit = TaskSnapshot.LIMIT
    for (maximum in listOf("a".repeat(limit), "è".repeat(limit / 2), "🚌".repeat(limit / 4))) {
      slot.stage(maximum)
      assertEquals(limit, slot.bytes!!.size)
      assertEquals(maximum, TaskSnapshot(slot.bytes).takeRestored())
      slot.stage(maximum + "a")
      assertNull(slot.bytes)
    }
    slot.stage("Piazza Castello")
    slot.stage("")
    assertNull(slot.bytes)
  }

  @Test fun invalidBundleBytesAreDiscarded() {
    for (invalid in listOf(byteArrayOf(), ByteArray(TaskSnapshot.LIMIT + 1), byteArrayOf(0xc3.toByte(), 0x28))) {
      val slot = TaskSnapshot(invalid)
      assertNull(slot.takeRestored())
      assertNull(slot.bytes)
    }
  }

  @Test fun anOldSaveAndLateDestroyCannotReachANewLauncherTask() {
    val old = ActivityTaskState()
    old.restore(null)
    val previous = ActivityTaskState.current!!
    previous.takeRestored()
    previous.stage("Old view")
    val saved = previous.bytes!!
    val fresh = ActivityTaskState()
    fresh.restore(null)
    try {
      val current = ActivityTaskState.current!!
      previous.stage("Late write")
      old.detach()
      assertSame(current, ActivityTaskState.current)
      assertNull(current.takeRestored())
      assertNull(current.bytes)
      assertEquals("Old view", saved.decodeToString())
    } finally {
      fresh.detach()
    }
    assertNull(ActivityTaskState.current)
  }
}
