use ferrostar::deviation_detection::{RouteDeviation, RouteDeviationTracking};
use ferrostar::models::{
    BoundingBox, GeographicCoordinate, Route, RouteStep, SpokenInstruction, UserLocation,
};
use ferrostar::navigation_controller::{
    create_navigator,
    models::{CourseFiltering, NavigationControllerConfig, TripState, WaypointAdvanceMode},
    step_advance::SerializableStepAdvanceCondition,
};
use serde_json::Value;
use std::time::{Duration, SystemTime};

// This is the same asset Gradle embeds in the Android module's BuildConfig.
const POLICY: &str = include_str!(
    "../../../modules/avoid-navigation/android/src/main/assets/road-guidance-policy.json"
);
fn policy() -> Value {
    serde_json::from_str(POLICY).unwrap()
}
fn config(mode: &str) -> NavigationControllerConfig {
    let p = policy();
    let m = &p[mode];
    // Step advance and arrival use the maximum guidance accuracy; deviation uses its tighter bound.
    let accuracy = p["maximumGuidanceAccuracyMeters"].as_u64().unwrap() as u16;
    let deviation = p["deviationAccuracyMeters"].as_u64().unwrap() as u16;
    let entry = m["entryRadiusMeters"].as_u64().unwrap() as u16;
    let exit = m["exitDistanceMeters"].as_u64().unwrap() as u16;
    let condition = match m["strategy"].as_str().unwrap() {
        "entry-snapped-exit" => SerializableStepAdvanceCondition::DistanceEntryAndSnappedExit {
            distance_to_end_of_step: entry,
            distance_after_end_step: exit,
            minimum_horizontal_accuracy: accuracy,
            has_reached_end_of_current_step: false,
        },
        _ => panic!("Unknown shipped strategy"),
    };
    NavigationControllerConfig {
        waypoint_advance: WaypointAdvanceMode::WaypointWithinRange(
            p["arrivalRadiusMeters"].as_f64().unwrap(),
        ),
        step_advance_condition: condition.into(),
        arrival_step_advance_condition: SerializableStepAdvanceCondition::DistanceToEndOfStep {
            distance: p["arrivalRadiusMeters"].as_u64().unwrap() as u16,
            minimum_horizontal_accuracy: accuracy,
        }
        .into(),
        route_deviation_tracking: RouteDeviationTracking::StaticThreshold {
            minimum_horizontal_accuracy: deviation,
            max_acceptable_deviation: m["maximumRouteDeviationMeters"].as_f64().unwrap(),
        },
        snapped_location_course_filtering: CourseFiltering::SnapToRoute,
    }
}
fn coordinate(x: f64, y: f64) -> GeographicCoordinate {
    GeographicCoordinate {
        lat: y / 111_195.0,
        lng: x / 111_195.0,
    }
}
fn fix(x: f64, y: f64, accuracy: f64, second: u64) -> UserLocation {
    UserLocation {
        coordinates: coordinate(x, y),
        horizontal_accuracy: accuracy,
        course_over_ground: None,
        timestamp: SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000 + second),
        speed: None,
    }
}
fn route(points: &[(f64, f64)]) -> Route {
    let mut steps = points
        .windows(2)
        .enumerate()
        .map(|(index, pair)| {
            let distance = (pair[1].0 - pair[0].0).hypot(pair[1].1 - pair[0].1);
            RouteStep {
                geometry: pair.iter().map(|&(x, y)| coordinate(x, y)).collect(),
                distance,
                duration: distance / 10.0,
                road_name: None,
                exits: vec![],
                instruction: format!("step-{index}"),
                visual_instructions: vec![],
                spoken_instructions: vec![],
                annotations: None,
                incidents: vec![],
                driving_side: None,
                roundabout_exit_number: None,
            }
        })
        .collect::<Vec<_>>();
    let end = coordinate(points.last().unwrap().0, points.last().unwrap().1);
    let mut arrival = steps.last().unwrap().clone();
    arrival.geometry = vec![end, end];
    arrival.distance = 0.0;
    arrival.duration = 0.0;
    arrival.instruction = "arrival".into();
    steps.push(arrival);
    Route {
        geometry: points.iter().map(|&(x, y)| coordinate(x, y)).collect(),
        bbox: BoundingBox {
            sw: coordinate(-200.0, -200.0),
            ne: coordinate(300.0, 300.0),
        },
        distance: steps.iter().map(|s| s.distance).sum(),
        waypoints: vec![],
        steps,
    }
}
fn remaining(state: TripState) -> usize {
    match state {
        TripState::Navigating {
            remaining_steps, ..
        } => remaining_steps.len(),
        TripState::Complete { .. } => 0,
        _ => panic!("Unexpected idle"),
    }
}
fn corner_route() -> Route {
    route(&[
        (-100.0, 0.0),
        (0.0, 0.0),
        (0.0, 100.0),
        (100.0, 100.0),
        (100.0, 200.0),
    ])
}

#[test]
fn sparse_driving_fix_crosses_corner_without_entering_old_five_metre_circle() {
    for mode in ["car", "bicycle"] {
        let navigator = create_navigator(corner_route(), config(mode), false);
        let mut state = navigator.get_initial_state(fix(-50.0, 0.0, 5.0, 0));
        for (second, (x, y)) in [
            (-8.0, 0.0),
            (0.0, 8.0),
            (0.0, 22.0),
            (0.0, 36.0),
            (0.0, 50.0),
        ]
        .into_iter()
        .enumerate()
        {
            state = navigator.update_user_location(fix(x, y, 5.0, second as u64 + 1), state);
        }
        assert_eq!(
            remaining(state.trip_state()),
            4,
            "{mode} must advance after completing the turn"
        );
    }
}

#[test]
fn walking_sidewalk_does_not_advance_until_snapped_position_passes_corner() {
    let navigator = create_navigator(corner_route(), config("walk"), false);
    let mut state = navigator.get_initial_state(fix(-30.0, 8.0, 8.0, 0));
    for (second, x) in [-15.0, -8.0, -3.0].into_iter().enumerate() {
        state = navigator.update_user_location(fix(x, 8.0, 8.0, second as u64 + 1), state);
        assert_eq!(
            remaining(state.trip_state()),
            5,
            "sidewalk offset must not complete the turn early"
        );
    }
    state = navigator.update_user_location(fix(0.0, 13.0, 8.0, 4), state);
    assert_eq!(remaining(state.trip_state()), 4);
}

#[test]
fn every_accepted_accuracy_keeps_step_and_deviation_analysis_enabled() {
    for mode in ["walk", "bicycle", "car"] {
        let p = policy();
        let accepted = p["maximumGuidanceAccuracyMeters"].as_f64().unwrap();
        let normal = p[mode]["normalGuidanceAccuracyMeters"].as_f64().unwrap();
        let judged = p["deviationAccuracyMeters"].as_f64().unwrap();
        for accuracy in [1.0, 10.0, judged, normal, accepted] {
            let navigator = create_navigator(corner_route(), config(mode), false);
            let mut state = navigator.get_initial_state(fix(-8.0, 0.0, accuracy, 0));
            for (i, (x, y)) in [(-8.0, 0.0), (0.0, 8.0), (0.0, 22.0)]
                .into_iter()
                .enumerate()
            {
                state = navigator.update_user_location(fix(x, y, accuracy, i as u64 + 1), state);
            }
            assert_eq!(
                remaining(state.trip_state()),
                4,
                "{mode}: accepted {accuracy}m fix must advance"
            );
            state = navigator.update_user_location(fix(-100.0, 100.0, accuracy, 4), state);
            state = navigator.update_user_location(fix(-100.0, 100.0, accuracy, 5), state);
            let TripState::Navigating { deviation, .. } = state.trip_state() else {
                panic!("Unexpected completion")
            };
            // Coarser accepted fixes still advance but never declare deviation on their own.
            assert_eq!(
                matches!(deviation, RouteDeviation::Deviation { .. }),
                accuracy <= judged,
                "{mode}: {accuracy}m fix deviation analysis must follow the policy bound"
            );
        }
    }
}

#[test]
fn final_short_step_and_arrival_do_not_require_passing_destination_or_better_accuracy() {
    for mode in ["walk", "bicycle", "car"] {
        let accepted = policy()["maximumGuidanceAccuracyMeters"].as_f64().unwrap();
        let navigator = create_navigator(
            route(&[(-100.0, 0.0), (0.0, 0.0), (0.0, 3.0)]),
            config(mode),
            false,
        );
        let mut state = navigator.get_initial_state(fix(-30.0, 0.0, accepted, 0));
        for (i, (x, y)) in [(-8.0, 0.0), (0.0, 3.0), (0.0, 3.0), (0.0, 3.0)]
            .into_iter()
            .enumerate()
        {
            state = navigator.update_user_location(fix(x, y, accepted, i as u64 + 1), state);
        }
        assert_eq!(
            remaining(state.trip_state()),
            0,
            "{mode} arrival must work at accepted {accepted}m accuracy"
        );
    }
}

#[test]
fn current_snap_tracks_the_same_fix_on_a_mixed_accuracy_detour() {
    // The core's deviation flag can describe the previous update. Android therefore
    // compares each accepted fix with this update's snapped position (see RoadProgressPolicy).
    let navigator = create_navigator(corner_route(), config("car"), false);
    let mut state = navigator.get_initial_state(fix(-70.0, 0.0, 5.0, 0));
    for (time, (y, accuracy)) in [
        (-30.0, 7.0),
        (-62.0, 9.0),
        (-75.0, 45.0),
        (-80.0, 6.0),
        (-82.0, 45.0),
        (-84.0, 7.0),
    ]
    .into_iter()
    .enumerate()
    {
        let x = -70.0 + time as f64;
        state = navigator.update_user_location(fix(x, y, accuracy, time as u64 + 1), state);
        let TripState::Navigating {
            snapped_user_location,
            ..
        } = state.trip_state()
        else {
            panic!("Unexpected completion");
        };
        let snapped = snapped_user_location.coordinates;
        assert!((snapped.lng * 111_195.0 - x).abs() < 0.5);
        assert!((snapped.lat * 111_195.0).abs() < 0.5);
    }
}

#[test]
fn core_completion_alone_does_not_confirm_arrival_after_a_fly_by() {
    let navigator = create_navigator(route(&[(0.0, 0.0), (100.0, 0.0)]), config("car"), false);
    let mut state = navigator.get_initial_state(fix(0.0, 0.0, 5.0, 0));
    for (time, x) in [30.0, 70.0, 85.0, 98.0, 130.0, 150.0, 165.0, 180.0]
        .into_iter()
        .enumerate()
    {
        state = navigator.update_user_location(fix(x, 0.0, 5.0, time as u64 + 1), state);
        // Keep the Android-side endpoint check even once the core is terminal.
        assert_eq!(remaining(state.trip_state()) == 0, x >= 98.0);
    }
}

#[test]
fn a_parallel_street_can_report_zero_remaining_before_arrival() {
    let navigator = create_navigator(route(&[(0.0, 0.0), (100.0, 0.0)]), config("car"), false);
    let mut state = navigator.get_initial_state(fix(0.0, 0.0, 5.0, 0));
    for (time, x) in [60.0, 85.0, 99.0, 100.0].into_iter().enumerate() {
        state = navigator.update_user_location(fix(x, 40.0, 5.0, time as u64 + 1), state);
    }
    let TripState::Navigating {
        progress,
        user_location,
        snapped_user_location,
        ..
    } = state.trip_state()
    else {
        panic!("A parallel street is not a confirmed arrival");
    };
    assert!(progress.distance_remaining < 0.01);
    let offset = user_location.coordinates.lat - snapped_user_location.coordinates.lat;
    assert!((offset * 111_195.0 - 40.0).abs() < 0.5);
}

#[test]
fn resuming_inside_a_voice_threshold_requires_a_fresh_distance() {
    // Same approach and near triggers as ItalianManeuvers. The trigger identifies
    // the cue. RoadSpeech uses the live distance from this same update.
    for (mode, approach, near, before, after) in [
        ("car", 250.0, 35.0, 300.0, 72.0),
        ("bicycle", 150.0, 25.0, 162.0, 58.2),
        ("walk", 80.0, 12.0, 90.0, 29.0),
    ] {
        let mut path = route(&[(-400.0, 0.0), (0.0, 0.0), (0.0, -200.0)]);
        path.steps[0].spoken_instructions = [approach, near]
            .into_iter()
            .map(|trigger_distance_before_maneuver| SpokenInstruction {
                text: "Svolta a destra".into(),
                ssml: None,
                trigger_distance_before_maneuver,
                utterance_id: Default::default(),
            })
            .collect();
        let navigator = create_navigator(path, config(mode), false);
        let state = navigator.get_initial_state(fix(-before, 0.0, 5.0, 0));
        let recovered = navigator.update_user_location(fix(-after, 0.0, 5.0, 45), state);
        let TripState::Navigating {
            spoken_instruction: Some(cue),
            progress,
            ..
        } = recovered.trip_state()
        else {
            panic!("Expected an approach cue");
        };
        assert_eq!(cue.trigger_distance_before_maneuver, approach);
        assert!((progress.distance_to_next_maneuver - after).abs() < 0.1);
    }
}

#[test]
fn destination_prompt_has_time_to_play_before_the_arrival_step() {
    // Android flushes speech as soon as only the zero-length arrival step
    // remains. Waiting for Complete would overstate the available time.
    for (mode, speed, interval) in [
        ("walk", 1.5, 2),
        ("bicycle", 6.0, 2),
        ("bicycle", 8.0, 1),
        ("car", 13.89, 2),
        ("car", 22.22, 1),
    ] {
        let length = 180.0;
        let spacing = speed * interval as f64;
        let mut path = route(&[(0.0, 0.0), (length, 0.0)]);
        path.steps[0].spoken_instructions.push(SpokenInstruction {
            text: "La destinazione è a destra".into(),
            ssml: None,
            trigger_distance_before_maneuver: policy()[mode]["finalPromptMeters"].as_f64().unwrap(),
            utterance_id: Default::default(),
        });
        let navigator = create_navigator(path, config(mode), false);
        // Shift the fixes relative to both the cue and the arrival radius.
        for phase in [0.0, 0.5, 0.9] {
            let position = |sample: u64| {
                let x = (sample as f64 + phase) * spacing;
                fix(x.min(length), 0.0, 5.0, sample * interval)
            };
            let mut state = navigator.get_initial_state(position(0));
            let mut prompt = None;
            let mut arrival = None;
            for sample in 1..=(length / spacing).ceil() as u64 + 2 {
                state = navigator.update_user_location(position(sample), state);
                let TripState::Navigating {
                    remaining_steps,
                    spoken_instruction,
                    ..
                } = state.trip_state()
                else {
                    break;
                };
                if remaining_steps.len() == 1 {
                    arrival.get_or_insert(sample * interval);
                } else if spoken_instruction.is_some() {
                    prompt.get_or_insert(sample * interval);
                }
            }
            let scenario = format!("{mode} at {speed} m/s, {interval}s fixes, phase {phase}");
            assert_eq!(remaining(state.trip_state()), 0, "{scenario}");
            assert!(
                matches!((prompt, arrival), (Some(start), Some(end)) if start + 3 <= end),
                "{scenario}: prompt at {prompt:?}, arrival step at {arrival:?}"
            );
        }
    }
}

#[test]
fn a_missed_turn_can_look_immediate_long_after_passing_the_junction() {
    for mode in ["walk", "bicycle", "car"] {
        let navigator = create_navigator(corner_route(), config(mode), false);
        let mut state = navigator.get_initial_state(fix(-25.0, 0.0, 5.0, 0));
        for (i, x) in [-10.0, -2.0, 6.0, 14.0, 22.0, 30.0, 38.0, 42.0]
            .into_iter()
            .enumerate()
        {
            state = navigator.update_user_location(fix(x, 0.0, 5.0, i as u64 + 1), state);
        }
        let TripState::Navigating {
            progress,
            snapped_user_location,
            remaining_steps,
            ..
        } = state.trip_state()
        else {
            panic!("Unexpected completion");
        };
        assert_eq!(remaining_steps.len(), 5);
        assert!(progress.distance_to_next_maneuver < 0.1);
        assert!((snapped_user_location.coordinates.lng * 111_195.0).abs() < 0.1);
    }
}
