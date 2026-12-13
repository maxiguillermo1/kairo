use crate::CoreError;

/// A day's grade, best first. The stored text is the grade as the person sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Mood {
    APlus,
    A,
    B,
    C,
    D,
    F,
}

impl Mood {
    pub const ALL: [Mood; 6] = [Mood::APlus, Mood::A, Mood::B, Mood::C, Mood::D, Mood::F];

    pub fn as_str(self) -> &'static str {
        match self {
            Mood::APlus => "A+",
            Mood::A => "A",
            Mood::B => "B",
            Mood::C => "C",
            Mood::D => "D",
            Mood::F => "F",
        }
    }

    /// What the grade counts for in an average: A+ 100, then ten less for each grade, F 50.
    pub fn percent(self) -> u32 {
        match self {
            Mood::APlus => 100,
            Mood::A => 90,
            Mood::B => 80,
            Mood::C => 70,
            Mood::D => 60,
            Mood::F => 50,
        }
    }

    /// The average of `moods` in whole percent, halves rounded up, and the grade it is nearest,
    /// a tie going to the better grade. Nothing when there are no moods.
    pub fn average(moods: impl IntoIterator<Item = Mood>) -> Option<(u32, Mood)> {
        let (sum, count) = moods.into_iter().fold((0u64, 0u64), |(sum, count), mood| {
            (sum + u64::from(mood.percent()), count + 1)
        });
        if count == 0 {
            return None;
        }
        let percent = u32::try_from((2 * sum + count) / (2 * count)).ok()?;
        let grade = Mood::ALL
            .into_iter()
            .find(|mood| percent + 5 >= mood.percent())
            .unwrap_or(Mood::F);
        Some((percent, grade))
    }

    pub fn parse(text: &str) -> Result<Mood, CoreError> {
        Mood::ALL
            .into_iter()
            .find(|mood| mood.as_str() == text)
            .ok_or_else(|| CoreError::BadMood(text.to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_average_is_the_mean_percent_and_its_nearest_grade() {
        assert_eq!(Mood::average([]), None);
        assert_eq!(Mood::average([Mood::APlus]), Some((100, Mood::APlus)));
        assert_eq!(Mood::average([Mood::F]), Some((50, Mood::F)));
        // 90 and 80 make 85: halfway, so the better grade.
        assert_eq!(Mood::average([Mood::A, Mood::B]), Some((85, Mood::A)));
        // 100, 80, 80 make 86.67, which is 87, nearest A.
        assert_eq!(
            Mood::average([Mood::APlus, Mood::B, Mood::B]),
            Some((87, Mood::A))
        );
        // 80, 70, 70 make 73.33, which is 73, nearest C.
        assert_eq!(Mood::average([Mood::B, Mood::C, Mood::C]), Some((73, Mood::C)));
        assert_eq!(Mood::average([Mood::D, Mood::F]), Some((55, Mood::D)));
        assert_eq!(Mood::average([Mood::F, Mood::F, Mood::D]), Some((53, Mood::F)));
    }

    #[test]
    fn every_grade_is_its_own_average() {
        for mood in Mood::ALL {
            assert_eq!(Mood::average([mood]), Some((mood.percent(), mood)));
        }
    }

    #[test]
    fn every_grade_reads_back_and_nothing_else_does() {
        for mood in Mood::ALL {
            assert_eq!(Mood::parse(mood.as_str()).ok(), Some(mood));
        }
        for bad in ["", "a", "A++", "E", " A", "A "] {
            assert!(Mood::parse(bad).is_err(), "{bad:?} was read as a grade");
        }
    }
}
