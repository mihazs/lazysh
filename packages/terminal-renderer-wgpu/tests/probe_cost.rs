//! What the app's device probe costs on this host (#1336), against the 2 s budget of `native_terminal_probe`. It has a
//! file of its own so that cargo runs it with no other GPU test beside it.

use std::time::{Duration, Instant};

use lazysh_terminal_renderer_wgpu::{probe, Policy};

#[test]
fn the_probe_fits_the_apps_budget_and_reports_its_cost() {
    let timed = |policy: &Policy| {
        let started = Instant::now();
        let answer = probe(policy);
        let elapsed = started.elapsed();
        eprintln!("probe cost: {} ms, {answer:?}", elapsed.as_millis());
        assert!(elapsed < Duration::from_secs(2), "{elapsed:?}");
        answer
    };
    // The shipping policy refuses a host whose only adapter is a software rasterizer; the test policy takes it, so
    // every host also reports what creating a device and drawing the self-test frame cost.
    let strict = Policy::for_platform();
    let _ = timed(&strict);
    timed(&strict.with_software()).expect("an adapter that draws the self-test frame");
}
