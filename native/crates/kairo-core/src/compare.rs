//! How a year, month or week compares with the one before it: the change in its average, in
//! percentage points. It answers "was this stretch lighter or heavier than the last?" without a
//! chart. A stretch still under way is compared as it stands.

use crate::{CoreError, Day, Mood, Span, Store};

impl Store {
    /// The moods of the year, month or week `day` is in, through `today`. A day still to come can be
    /// in the store, from a file or a clock set back. It is kept, and says nothing yet.
    pub fn span_moods(&self, day: Day, span: Span, today: Day) -> Result<Vec<Mood>, CoreError> {
        Ok(match span {
            Span::Year | Span::Month => self
                .year(day.year())?
                .into_iter()
                .filter(|(each, _)| *each <= today && (span == Span::Year || each.month() == day.month()))
                .map(|(_, mood)| mood)
                .collect(),
            Span::Week => {
                let mut moods = Vec::new();
                for each in day.week().into_iter().filter(|each| *each <= today) {
                    if let Some(entry) = self.entry(each)? {
                        moods.push(entry.mood);
                    }
                }
                moods
            }
        })
    }

    /// The average of the span `day` is in, less the average of the span before it, when both
    /// have a mood.
    pub fn average_change(&self, day: Day, span: Span, today: Day) -> Result<Option<i32>, CoreError> {
        let Some(before) = day.step(span, -1) else {
            return Ok(None);
        };
        let now = Mood::average(self.span_moods(day, span, today)?);
        let then = Mood::average(self.span_moods(before, span, today)?);
        Ok(match (now, then) {
            (Some((now, _)), Some((then, _))) => {
                Some(i32::try_from(now).unwrap_or(i32::MAX) - i32::try_from(then).unwrap_or(i32::MAX))
            }
            _ => None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(key: &str) -> Day {
        Day::parse(key).unwrap()
    }

    fn store(moods: &[(&str, Mood)]) -> Store {
        let mut store = Store::open_in_memory().unwrap();
        for (i, (key, mood)) in moods.iter().enumerate() {
            store.set_mood(day(key), *mood, 1 + i as i64).unwrap();
        }
        store
    }

    #[test]
    fn each_span_is_compared_with_the_one_before() {
        use Mood::*;
        let store = store(&[
            ("2025-06-01", C), // 2025: 70
            ("2026-01-05", A), // 2026: 90 and 80, so 85
            ("2026-01-06", B),
            ("2025-12-31", D),     // December 2025: 60
            ("2026-01-04", APlus), // January 2026 with the 4th: 100, 90, 80, so 90
        ]);
        // 2026 holds 100, 90, 80: 90. 2025 holds 70 and 60: 65.
        assert_eq!(
            store
                .average_change(day("2026-01-06"), Span::Year, day("2026-12-31"))
                .unwrap(),
            Some(25)
        );
        // January against December, across the year.
        assert_eq!(
            store
                .average_change(day("2026-01-06"), Span::Month, day("2026-12-31"))
                .unwrap(),
            Some(30)
        );
        // The week of Sunday the 4th against the week of Sunday December 28th, which holds the 31st.
        assert_eq!(
            store
                .average_change(day("2026-01-06"), Span::Week, day("2026-12-31"))
                .unwrap(),
            Some(30)
        );
    }

    #[test]
    fn nothing_to_compare_with_is_no_change() {
        use Mood::*;
        let store = store(&[("2026-03-10", B)]);
        for span in [Span::Year, Span::Month, Span::Week] {
            assert_eq!(
                store
                    .average_change(day("2026-03-10"), span, day("2026-12-31"))
                    .unwrap(),
                None
            );
        }
        assert_eq!(
            Store::open_in_memory()
                .unwrap()
                .average_change(day("2026-03-10"), Span::Year, day("2026-12-31"))
                .unwrap(),
            None
        );
    }

    #[test]
    fn a_lower_stretch_is_a_negative_change_and_an_equal_one_is_zero() {
        use Mood::*;
        let store = store(&[("2026-02-10", A), ("2026-03-10", C), ("2026-04-10", C)]);
        assert_eq!(
            store
                .average_change(day("2026-03-01"), Span::Month, day("2026-12-31"))
                .unwrap(),
            Some(-20)
        );
        assert_eq!(
            store
                .average_change(day("2026-04-30"), Span::Month, day("2026-12-31"))
                .unwrap(),
            Some(0)
        );
    }

    #[test]
    fn days_still_to_come_are_not_compared() {
        let store = store(&[
            ("2026-01-05", Mood::B),
            ("2026-02-05", Mood::B),
            ("2026-02-20", Mood::F),
        ]);
        let change = |today: &str| {
            store
                .average_change(day("2026-02-05"), Span::Month, day(today))
                .unwrap()
        };
        assert_eq!(change("2026-02-10"), Some(0));
        assert_eq!(change("2026-02-20"), Some(-15));
    }
}
