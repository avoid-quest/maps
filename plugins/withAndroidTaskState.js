const { withMainActivity } = require('expo/config-plugins');

// Keep Expo's super.onCreate(null). Restoring the Android view hierarchy
// would give the new React surface stale view state from a different tree.
const hooks = `
  private val avoidTask = quest.avoid.maps.task.ActivityTaskState()

  override fun onSaveInstanceState(outState: android.os.Bundle) {
    super.onSaveInstanceState(outState)
    avoidTask.save(outState)
  }

  override fun onDestroy() {
    avoidTask.detach()
    super.onDestroy()
  }
`;

module.exports = function withAndroidTaskState(config) {
  return withMainActivity(config, mod => {
    const { language, contents } = mod.modResults;
    const activity = 'class MainActivity : ReactActivity() {';
    const create = 'super.onCreate(null)';
    const restore = 'avoidTask.restore(savedInstanceState)';
    // The splash plugin can insert generated lines between these two calls.
    if (contents.includes(hooks) && contents.includes(restore) && contents.indexOf(restore) < contents.indexOf(create)) return mod;
    if (language !== 'kt' || !contents.includes(activity) || !contents.includes(create) ||
        !/override fun onCreate\(savedInstanceState: (?:android\.os\.)?Bundle\?\)/.test(contents) ||
        /\b(?:onSaveInstanceState|onDestroy|avoidTask)\b/.test(contents)) {
      throw new Error('Review Android task state for the new Expo MainActivity template.');
    }
    mod.modResults.contents = contents.replace(activity, activity + hooks).replace(create, restore + '\n    ' + create);
    return mod;
  });
};
