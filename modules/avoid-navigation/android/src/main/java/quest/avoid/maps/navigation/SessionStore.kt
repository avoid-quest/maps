package quest.avoid.maps.navigation

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** Order saves when they are requested, even if a large earlier itinerary encodes last. */
internal class CheckpointFence {
  private var generation = 0L
  @Synchronized fun reserve() = ++generation
  @Synchronized fun commit(token: Long, write: () -> Unit) {
    if (token == generation) write()
  }
  @Synchronized fun clear(delete: () -> Unit) { generation++; delete() }
  @Synchronized fun <T> read(load: () -> T): T = load()
}

/** One interrupted session, outside Android backup. Stop deletes its destination and route. */
internal class SessionStore(context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "navigation-session.json"))
  private val fence = CheckpointFence()
  suspend fun save(id: String, destination: Point, mode: String, transitPlan: Map<String, Any?>? = null, origin: Point? = null,
    manualTransit: Boolean = false, progress: TransitCheckpoint? = null) {
    val token = fence.reserve()
    withContext(Dispatchers.IO) {
      try {
        val json = JSONObject().put("version", 1).put("sessionId", id).put("mode", mode)
          .put("latitude", destination.latitude).put("longitude", destination.longitude)
        if (transitPlan != null) {
          json.put("transitPlan", JSONObject(transitPlan)).put("manualTransit", manualTransit)
          if (progress != null) json.put("confirmedLeg", progress.legIndex).put("aboard", progress.aboard)
        }
        if (origin != null) json.put("origin", JSONObject(origin.bridge()))
        val bytes = json.toString().toByteArray()
        require(bytes.size <= MAX_BYTES)
        fence.commit(token) {
          val stream = file.startWrite()
          try { stream.write(bytes); file.finishWrite(stream) } catch (error: Exception) { file.failWrite(stream); throw error }
        }
      } catch (error: Exception) {
        // Never offer an obsolete boarding on restart, or clear a newer session.
        fence.commit(token) { file.delete() }
        throw error
      }
    }
  }
  fun read(): Map<String, Any?>? = runCatching {
    val bytes = fence.read {
      file.openRead().use { stream ->
        val buffer = java.io.ByteArrayOutputStream()
        val chunk = ByteArray(8_192)
        while (true) {
          val count = stream.read(chunk)
          if (count < 0) break
          require(buffer.size() + count <= MAX_BYTES)
          buffer.write(chunk, 0, count)
        }
        buffer.toByteArray()
      }
    }
    val json = JSONObject(bytes.toString(Charsets.UTF_8))
    val point = Point(json.getDouble("latitude"), json.getDouble("longitude"))
    val mode = json.getString("mode")
    val id = json.getString("sessionId")
    require(json.getInt("version") == 1 && point.valid() && mode in setOf("walk", "bicycle", "car", "transit"))
    require(UUID.fromString(id).toString() == id)
    mutableMapOf<String, Any?>("sessionId" to id, "destination" to point.bridge(), "mode" to mode).apply {
      json.optJSONObject("transitPlan")?.let {
        put("transitPlan", decode(it, 0))
        put("manualTransit", json.optBoolean("manualTransit", false))
        if (json.has("confirmedLeg")) put("progress", TransitCheckpoint(json.getInt("confirmedLeg"), json.getBoolean("aboard")))
      }
      json.optJSONObject("origin")?.let { put("origin", decode(it, 0)) }
    }
  }.getOrNull()
  private fun decode(value: Any?, depth: Int): Any? {
    require(depth <= 20)
    return when (value) {
      JSONObject.NULL, null -> null
      is JSONObject -> value.keys().asSequence().associateWith { decode(value.get(it), depth + 1) }
      is JSONArray -> (0 until value.length()).map { decode(value.get(it), depth + 1) }
      else -> value
    }
  }
  fun clear() = fence.clear { file.delete() }
  companion object { private const val MAX_BYTES = 2_000_000 }
}
