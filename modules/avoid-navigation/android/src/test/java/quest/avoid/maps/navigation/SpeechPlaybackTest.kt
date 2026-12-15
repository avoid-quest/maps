package quest.avoid.maps.navigation

import android.speech.tts.TextToSpeech
import org.junit.Assert.*
import org.junit.Test

class SpeechPlaybackTest {
  @Test fun anInterveningClientCannotSupplyTheLanguageOfTheNextPrompt() {
    val queue = mutableListOf<String>()
    val spoken = mutableListOf<String>()
    repeat(2) {
      var language = "en"
      queue.add("old prompt")
      assertTrue(enqueueOfflinePrompt(
        stop = { queue.clear(); TextToSpeech.SUCCESS },
        selectVoice = { queue.add("load Italian"); TextToSpeech.SUCCESS },
        speak = { mode ->
          if (mode == TextToSpeech.QUEUE_FLUSH) queue.clear()
          queue.add("next prompt")
          for (event in queue) if (event == "load Italian") language = "it" else spoken.add("$event:$language")
          TextToSpeech.SUCCESS
        },
      ))
    }
    assertEquals(listOf("next prompt:it", "next prompt:it"), spoken)
  }

  @Test fun aFailedStopOrVoiceLoadLeavesTheEngineSilent() {
    assertFalse(enqueueOfflinePrompt({ TextToSpeech.ERROR }, { error("selected") }, { error("spoken") }))
    assertFalse(enqueueOfflinePrompt({ TextToSpeech.SUCCESS }, { TextToSpeech.ERROR }, { error("spoken") }))
    assertFalse(enqueueOfflinePrompt({ TextToSpeech.SUCCESS }, { TextToSpeech.SUCCESS }, { TextToSpeech.ERROR }))
  }

  @Test fun delayedCallbacksFromTheOldTurnCannotReleaseTheNewPromptsFocus() {
    val playback = SpeechPlayback()
    val old = playback.start()
    val current = playback.start()
    assertFalse(playback.finish(old))
    assertFalse(playback.finish(null))
    assertTrue(playback.finish(current))
    assertFalse(playback.finish(current))
    assertFalse(playback.cancel())
  }

  @Test fun mutedOrOffRoutePromptsAreInvalidatedBeforeCallingThePlatform() {
    val playback = SpeechPlayback()
    val previous = playback.start()
    assertTrue(playback.cancel())
    assertFalse(playback.finish(previous))
    assertFalse(playback.cancel())
    val retry = playback.start()
    assertNotEquals(previous, retry)
    assertFalse(playback.finish(previous))
    assertTrue(playback.finish(retry))
  }
}
