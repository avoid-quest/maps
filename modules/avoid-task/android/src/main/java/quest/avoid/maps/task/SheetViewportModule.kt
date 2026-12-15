package quest.avoid.maps.task

import android.content.Context
import android.graphics.Rect
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

/** React Native's overflow hidden clips drawing, but Android also needs a
 * real visible rectangle for accessibility. Keep Yoga in charge of layout. */
class SheetViewport(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    clipBounds = Rect(0, 0, width, height)
  }
}

class SheetViewportModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AvoidSheetViewport")
    View(SheetViewport::class) {}
  }
}
