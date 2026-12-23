//! Steady memory budget of many sessions at the scrollback cap, and no growth over open/close churn
//! (#1338). A test binary of its own: the resident set is process-wide. The recorded figures, what
//! `rss_kib` reads on each OS and the budget's reasoning are in docs/architecture/terminal-benchmarks.md.

mod support;

use lazysh_terminal_runtime::{Hub, HubConfig};
use std::time::Duration;
use support::*;

const SCROLLBACK: usize = 4 << 20;
/// Budget per full session in KiB: the cap plus the VT's own tables, with headroom over the
/// 3.9 MiB measured on the recording host (allocators differ; this guards a regression, not a device).
const PER_SESSION_BUDGET_KIB: u64 = 5 * 1024;

fn full_sessions(hub: &Hub, count: usize, lines: &[u8]) -> Vec<Fixture> {
    let fixtures: Vec<_> = (0..count)
        .map(|n| session(hub, &format!("s{n}"), config(80, 24, SCROLLBACK)))
        .collect();
    fixtures.iter().for_each(|f| f.send(lines));
    fixtures.iter().for_each(|f| f.settle(lines.len() as u64));
    fixtures
}

#[test]
fn five_and_ten_full_sessions_stay_in_budget_and_churn_does_not_grow_the_process() {
    if rss_kib().is_none() {
        return; // this OS has no resident-memory reading
    }
    // Compaction off: this measures the steady cost of a session whose scrollback is full.
    let hub = Hub::new(HubConfig {
        compress_after: None,
        ..HubConfig::default()
    });
    let lines = fit_lines(8 << 20, 80);
    for count in [5usize, 10] {
        let start = rss_kib().unwrap();
        let fixtures = full_sessions(&hub, count, &lines);
        let filled = rss_kib().unwrap() - start;
        std::thread::sleep(Duration::from_secs(1));
        let steady = rss_kib().unwrap() - start;
        report(format_args!(
            "{count} sessions: filled {filled} KiB, steady {steady} KiB, {} KiB per session",
            steady / count as u64
        ));
        assert!(
            steady <= count as u64 * PER_SESSION_BUDGET_KIB,
            "{count} full sessions hold {steady} KiB, budget {} KiB",
            count as u64 * PER_SESSION_BUDGET_KIB
        );
        assert!(
            steady <= filled + 256,
            "resident memory kept growing while idle: {filled} -> {steady} KiB"
        );
        if count == 5 {
            // Started from a clean process, so a result near zero means the fill did not happen.
            assert!(
                steady > count as u64 * 2 * 1024,
                "{count} sessions hold only {steady} KiB"
            );
        }
        fixtures.iter().for_each(|f| f.session.close());
    }

    let chunk = fit_lines(1 << 20, 80);
    let mut round_rss = Vec::new();
    for _ in 0..30 {
        let fixtures = full_sessions(&hub, 10, &chunk);
        fixtures.iter().for_each(|f| f.session.close());
        round_rss.push(rss_kib().unwrap());
    }
    let (warm, last) = (round_rss[4], round_rss[29]);
    report(format_args!(
        "churn: round 5 {warm} KiB, round 30 {last} KiB, all rounds {round_rss:?}"
    ));
    // The iOS simulator's allocator took 1,040 KiB more in one run, once, up to the plateau another
    // run held from round 1; a session kept alive costs hundreds of KiB, 25 rounds of 10 tens of MiB.
    let slack = if cfg!(target_os = "ios") { 2048 } else { 1024 };
    assert!(
        last <= warm + slack,
        "open/close churn grew the process from {warm} to {last} KiB"
    );
}
