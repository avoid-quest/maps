package quest.avoid.maps.navigation

/** Road failures release positioning. Only Retry may restart it and authorize another route. */
internal class NavigationRecovery {
  private enum class State { READY, ROAD_RETRY_REQUIRED, ROAD_RETRY_WAITING_FOR_FIX }
  private var state = State.READY
  val roadRetryRequired get() = state == State.ROAD_RETRY_REQUIRED
  val manualRoutePending get() = state == State.ROAD_RETRY_WAITING_FOR_FIX
  fun roadFailed() { state = State.ROAD_RETRY_REQUIRED }
  /** A GPS-only retry keeps a valid route usable offline. */
  fun requestRoadRetry(hasRoute: Boolean, offRoute: Boolean) {
    if (!hasRoute || offRoute || roadRetryRequired) {
      state = State.ROAD_RETRY_WAITING_FOR_FIX
    }
  }
  fun routeRequested() { state = State.READY }
  fun clear() { state = State.READY }
}
