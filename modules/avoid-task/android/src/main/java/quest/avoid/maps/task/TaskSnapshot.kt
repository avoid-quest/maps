package quest.avoid.maps.task

import java.nio.charset.CharacterCodingException

/**
 * One Android activity instance. The JS thread stages immutable UTF-8 bytes
 * ahead of time. Saving on the UI thread needs no JS callback, I/O or encoding.
 * The budget leaves room for the rest of the activity's Binder transaction.
 */
internal class TaskSnapshot(restored: ByteArray?) {
  @Volatile var bytes: ByteArray? = restored?.takeIf { it.size in 1..LIMIT }
    private set
  private var claimed = false

  // Keep the bytes available to Android if it saves again before JS stages
  // the next view. The React root can consume this initial value only once.
  @Synchronized fun takeRestored(): String? {
    if (claimed) return null
    claimed = true
    return try {
      bytes?.decodeToString(throwOnInvalidSequence = true)
    } catch (_: CharacterCodingException) {
      bytes = null
      null
    }
  }

  @Synchronized fun stage(snapshot: String?) {
    if (!claimed) return
    bytes = snapshot?.takeIf { it.length in 1..LIMIT }
      ?.encodeToByteArray()?.takeIf { it.size <= LIMIT }
  }

  companion object {
    const val LIMIT = 128 * 1024
  }
}
