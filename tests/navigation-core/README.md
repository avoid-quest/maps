# Ferrostar core trajectory regressions

Run from the repository root with a Rust toolchain and Cargo installed:

```sh
cargo test --locked --manifest-path tests/navigation-core/Cargo.toml
```

Rust is a test-only prerequisite, separate from the Bun/Node application toolchain. The manifest declares Rust 1.88 or later; the recorded host run used 1.98.1. The first run downloads the pinned Git source and locked crates. Generated build output is ignored.

The harness executes the actual Ferrostar **0.57.0** Rust navigation controller, pinned to the tag's source commit `4e2d7f647952c0a4060efd584e6edfc6148092b9`. It consumes the same [road guidance policy](../../modules/avoid-navigation/android/src/main/assets/road-guidance-policy.json) embedded in the Android module's `BuildConfig`.

Synthetic trajectories cover sparse bicycle/car fixes around a corner, pedestrian sidewalk offset, step advance at representative accuracies (1 m, 10 m, the 25-metre deviation bound, each mode's normal accuracy and the 50-metre maximum) and deviation only at or below the 25-metre bound, and a three-metre final step that must finish without travelling beyond the destination. Further traces exercise a mixed-accuracy detour, a parallel street projecting onto the endpoint, and a fly-by that leaves the core in a terminal state. Kotlin policy tests check that each tight fix is compared to the same observation’s snap and a fly-by can still trigger the normal reroute budget. TypeScript tests check that retained positions cannot be reused for transit replanning after native confidence is lost.

The signal-loss traces also check a late approach prompt and a missed turn with a zero countdown. Matching Kotlin tests exercise prompt selection and rejection of an unsupported countdown.

These host-core regressions do not load the published Android library through JNA, exercise the Android bridge, or validate physical GPS, voice timing or service lifetime. Keep those acceptance checks separate, as described in [navigation.md](../../docs/development/navigation.md).
