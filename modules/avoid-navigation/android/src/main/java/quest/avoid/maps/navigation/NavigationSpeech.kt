package quest.avoid.maps.navigation

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import java.util.Locale

// Another client can change the engine's active language. Android queues
// voice loads, so QUEUE_FLUSH after setVoice could discard our language.
internal inline fun enqueueOfflinePrompt(
  stop: () -> Int, selectVoice: () -> Int, speak: (Int) -> Int,
): Boolean = stop() == TextToSpeech.SUCCESS &&
  selectVoice() == TextToSpeech.SUCCESS && speak(TextToSpeech.QUEUE_ADD) == TextToSpeech.SUCCESS

/** Main-thread owner of the one active prompt. Android can finish a flushed prompt out of order. */
internal class SpeechPlayback {
  private var sequence = 0L
  private var current: String? = null
  fun start(): String = (++sequence).toString().also { current = it }
  fun finish(id: String?): Boolean {
    if (id == null || id != current) return false
    current = null
    return true
  }
  fun cancel(): Boolean = finish(current)
}

/** Uses only an installed Italian voice explicitly declaring no network requirement. */
internal class NavigationSpeech(context: Context, private val changed: (String) -> Unit) {
  private val handler = Handler(Looper.getMainLooper())
  private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
  private val playback = SpeechPlayback()
  private var closed = false
  private var selectedVoice: Voice? = null
  private var muted = false
  private var tts: TextToSpeech? = null
  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) handler.post { flush() }
  }
  private val focusRequest = if (Build.VERSION.SDK_INT >= 26) AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
    .setAudioAttributes(attributes).setOnAudioFocusChangeListener(focusListener, handler).build() else null

  init {
    changed("initializing")
    try {
      tts = TextToSpeech(context.applicationContext) { status -> handler.post {
        if (closed) return@post
        val engine = tts
        val voice = if (status == TextToSpeech.SUCCESS) runCatching {
          engine?.voices?.filter { it.locale.language == Locale.ITALIAN.language && !it.isNetworkConnectionRequired &&
              it.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) != true }
            ?.sortedByDescending { it.quality }?.firstOrNull()
        }.getOrNull() else null
        val ready = voice != null && engine != null && runCatching {
          engine.setVoice(voice) == TextToSpeech.SUCCESS &&
            engine.setAudioAttributes(attributes) == TextToSpeech.SUCCESS &&
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
              override fun onStart(utteranceId: String?) = Unit
              override fun onDone(utteranceId: String?) = complete(utteranceId)
              override fun onStop(utteranceId: String?, interrupted: Boolean) = complete(utteranceId)
              @Suppress("OVERRIDE_DEPRECATION")
              override fun onError(utteranceId: String?) = complete(utteranceId, error = true)
              override fun onError(utteranceId: String?, errorCode: Int) = complete(utteranceId, error = true)
            }) == TextToSpeech.SUCCESS
        }.getOrDefault(false)
        if (ready) selectedVoice = voice
        publishState()
      } }
    } catch (_: Exception) { changed("unavailable") }
  }
  private fun publishState() = changed(if (muted) "muted" else if (selectedVoice != null) "ready" else "unavailable")
  fun mute(value: Boolean) { muted = value; if (value) flush(); publishState() }
  fun speak(text: String): Boolean {
    if (closed || muted) return false
    val engine = tts ?: return false
    val voice = selectedVoice ?: return false
    val granted = runCatching {
      if (Build.VERSION.SDK_INT >= 26) audio.requestAudioFocus(focusRequest!!) else {
        @Suppress("DEPRECATION")
        audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
      }
    }.getOrNull()
    if (granted != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
    val id = playback.start()
    // A vendor TTS failure cannot interrupt visual guidance or the positioning service.
    val started = runCatching {
      enqueueOfflinePrompt(engine::stop, { engine.setVoice(voice) }) { queue ->
        engine.speak(text, queue, null, id)
      }
    }.getOrDefault(false)
    if (!started) { flush(); failed() }
    return started
  }

  private fun complete(id: String?, error: Boolean = false) {
    handler.post {
      if (closed || !playback.finish(id)) return@post
      releaseFocus()
      if (error) failed()
    }
  }

  fun flush() {
    if (!playback.cancel()) return
    runCatching { tts?.stop() }
    releaseFocus()
  }
  private fun failed() { if (!closed) { selectedVoice = null; publishState() } }
  private fun releaseFocus() {
    runCatching {
      if (Build.VERSION.SDK_INT >= 26) audio.abandonAudioFocusRequest(focusRequest!!) else {
        @Suppress("DEPRECATION")
        audio.abandonAudioFocus(focusListener)
      }
    }
  }
  fun close() { closed = true; flush(); runCatching { tts?.shutdown() }; tts = null }
}
