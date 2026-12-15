const { AndroidConfig, withAndroidManifest, withAndroidStyles, withMainActivity } = require('expo/config-plugins');

// React Native 0.81 refreshes DeviceInfo on resume. A change from Quick
// Settings can keep this activity in front. Refresh only that listener while
// resumed so the next layout cannot resend an obsolete fontScale to JS.
const displayHandler = `
  private var lastFontScale = Float.NaN
  private var lastDensity = 0

  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
    super.onConfigurationChanged(newConfig)
    val densityChanged = lastDensity != newConfig.densityDpi
    if (!densityChanged && newConfig.fontScale == lastFontScale) return
    lastDensity = newConfig.densityDpi
    lastFontScale = newConfig.fontScale

    val context = reactHost?.currentReactContext ?: return
    if (!context.hasActiveReactInstance()) return
    com.facebook.react.uimanager.DisplayMetricsHolder.initDisplayMetrics(applicationContext)
    if (context.lifecycleState == com.facebook.react.common.LifecycleState.RESUMED) {
      val deviceInfo = context.getNativeModule("DeviceInfo") as? com.facebook.react.bridge.LifecycleEventListener
      deviceInfo?.onHostResume()
    }
    if (densityChanged) {
      // The window can have the same size in pixels but a new size in dp.
      // Remeasure the React surface without discarding the map and task.
      findViewById<android.view.ViewGroup>(android.R.id.content)?.getChildAt(0)?.requestLayout()
    }
  }
`;

module.exports = function withAndroidDisplayChanges(config) {
  // MapLibre covers the surface for the first few frames. Use the activity's
  // DayNight background so its default beige foreground cannot flash in dark mode.
  config = withAndroidStyles(config, mod => {
    AndroidConfig.Styles.assignStylesValue(mod.modResults, {
      parent: AndroidConfig.Styles.getAppThemeGroup(), add: true,
      name: 'maplibre_foregroundLoadColor', value: '?android:attr/colorBackground',
    });
    return mod;
  });
  config = withAndroidManifest(config, mod => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const changes = new Set(activity.$['android:configChanges']?.split('|').filter(Boolean));
    changes.add('fontScale');
    changes.add('density');
    changes.add('smallestScreenSize');
    activity.$['android:configChanges'] = [...changes].join('|');
    return mod;
  });
  return withMainActivity(config, mod => {
    const { language, contents } = mod.modResults;
    if (contents.includes(displayHandler)) return mod;
    const activity = 'class MainActivity : ReactActivity() {';
    if (language !== 'kt' || !contents.includes(activity) || /\bonConfigurationChanged\s*\(/.test(contents)) {
      throw new Error('Review Android display changes for the new Expo MainActivity template.');
    }
    mod.modResults.contents = contents.replace(activity, activity + displayHandler);
    return mod;
  });
};
