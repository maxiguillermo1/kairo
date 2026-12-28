/// The time a change is stamped with: the phone's clock, but never earlier than a change already
/// stamped or seen. A phone whose clock was set back still orders its next change after its last
/// one (the React Native app's audit row 86; a hybrid logical clock with no node id).
/// 2200-01-01 UTC. A time at or past it is not a time: the React Native app's change clock ignores
/// one, the import leaves one out, and this clock does not follow a phone that reads one.
pub const LATEST_TIME_MS: i64 = 7_258_118_400_000;
/// 2199-01-01 UTC. No clock and no file takes this phone's stamps past it, so the changes made after
/// one that tried still fit before `LATEST_TIME_MS`, a millisecond each, with room for billions.
pub const LATEST_SEEN_MS: i64 = LATEST_TIME_MS - 365 * 86_400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ChangeClock {
    last_ms: i64,
}

impl ChangeClock {
    pub fn starting_after(last_ms: i64) -> Self {
        Self { last_ms }
    }

    pub fn last_ms(self) -> i64 {
        self.last_ms
    }

    /// The time for a change made now, later than every time given out or observed before.
    pub fn next(&mut self, wall_ms: i64) -> i64 {
        // A clock reading past 2200 would pin every later change to one moment, and then two
        // changes no longer order and two reminders share an id. It is passed over instead.
        let wall_ms = if wall_ms <= LATEST_SEEN_MS { wall_ms } else { 0 };
        self.last_ms = wall_ms.max(self.last_ms.saturating_add(1));
        self.last_ms
    }

    /// Takes in a time seen on a change from somewhere else, so later changes here order after it.
    pub fn observe(&mut self, seen_ms: i64) {
        self.last_ms = self.last_ms.max(seen_ms);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_wall_clock_while_it_moves_forward() {
        let mut clock = ChangeClock::default();
        assert_eq!(clock.next(1_000), 1_000);
        assert_eq!(clock.next(2_500), 2_500);
    }

    #[test]
    fn keeps_moving_forward_when_the_wall_clock_goes_back_or_stands_still() {
        let mut clock = ChangeClock::default();
        assert_eq!(clock.next(5_000), 5_000);
        assert_eq!(clock.next(5_000), 5_001);
        assert_eq!(clock.next(10), 5_002);
    }

    #[test]
    fn orders_after_a_time_it_has_seen() {
        let mut clock = ChangeClock::default();
        clock.observe(9_000);
        assert_eq!(clock.next(100), 9_001);
        clock.observe(50);
        assert_eq!(clock.next(100), 9_002);
    }
}
