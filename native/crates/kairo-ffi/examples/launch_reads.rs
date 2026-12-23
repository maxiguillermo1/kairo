//! Times the core calls a launch makes before Today is usable, on ten years of demo days.
//! `cargo run --release -p kairo-ffi --example launch_reads`. A measurement, not a test.
use kairo_ffi::Kairo;
use std::time::Instant;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = std::env::temp_dir().join(format!("kairo-launch-{}", std::process::id()));
    std::fs::create_dir_all(&dir)?;
    let db = dir.join("demo.db").to_string_lossy().to_string();
    let photos = dir.join("photos").to_string_lossy().to_string();
    {
        let core = Kairo::open(db.clone(), photos.clone())?;
        for back in 0..10 {
            let year = 2026 - back;
            let through = if back == 0 {
                "2026-12-22".to_string()
            } else {
                format!("{year}-12-31")
            };
            core.fill_demo_year(year, through)?;
        }
    }
    let ms = |t: Instant| t.elapsed().as_secs_f64() * 1000.0;
    for run in 1..=5 {
        let t = Instant::now();
        let core = Kairo::open(db.clone(), photos.clone())?;
        let open = ms(t);
        let t = Instant::now();
        core.day_view("2026-12-22".into())?;
        let day = ms(t);
        let t = Instant::now();
        core.steps()?;
        let steps = ms(t);
        let t = Instant::now();
        core.year_map(2026)?;
        let year = ms(t);
        let t = Instant::now();
        core.year_insights(2026, "2026-12-22".into())?;
        let insights = ms(t);
        println!(
            "run {run}: open {open:.1} ms, day {day:.1}, steps {steps:.1}, year map {year:.1}, insights {insights:.1}"
        );
    }
    std::fs::remove_dir_all(&dir).ok();
    Ok(())
}
