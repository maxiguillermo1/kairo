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
    fn every_grade_reads_back_and_nothing_else_does() {
        for mood in Mood::ALL {
            assert_eq!(Mood::parse(mood.as_str()).ok(), Some(mood));
        }
        for bad in ["", "a", "A++", "E", " A", "A "] {
            assert!(Mood::parse(bad).is_err(), "{bad:?} was read as a grade");
        }
    }
}
