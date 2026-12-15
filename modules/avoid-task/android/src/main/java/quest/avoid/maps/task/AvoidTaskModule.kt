package quest.avoid.maps.task

import android.os.Bundle
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

/**
 * MainActivity is singleTask. Attach before React's onCreate, when the
 * React context may still have no current Activity. Never retain an Activity
 * or consult intent extras. A fresh task always gets a new empty snapshot.
 */
class ActivityTaskState {
  private lateinit var snapshot: TaskSnapshot

  fun restore(saved: Bundle?) {
    snapshot = TaskSnapshot(saved?.getByteArray(KEY))
    current = snapshot
  }

  fun save(out: Bundle) {
    out.putByteArray(KEY, snapshot.bytes)
  }

  fun detach() {
    if (current === snapshot) current = null
  }

  companion object {
    private const val KEY = "quest.avoid.maps.task.v1"
    @Volatile internal var current: TaskSnapshot? = null
      private set
  }
}

class AvoidTaskModule : Module() {
  // Bind writes to the activity claimed by this React root. A late write
  // from a previous runtime cannot replace a new activity's restored value.
  private var owner = WeakReference<TaskSnapshot>(null)

  override fun definition() = ModuleDefinition {
    Name("AvoidTask")
    Function("takeRestored") {
      val snapshot = ActivityTaskState.current
      owner = WeakReference(snapshot)
      snapshot?.takeRestored()
    }
    Function("stage") { value: String? ->
      owner.get()?.stage(value)
      Unit
    }
  }
}
