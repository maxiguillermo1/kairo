//! One made-up person uses Kairo every day for twelve years, and a plain model beside it keeps what
//! their Kairo should hold. The model shares no code with the store: it is maps and lists.
//!
//! In those years they write and rewrite days, check habits, make and finish goals and reminders, add
//! photos, travel, set the clock wrong, remove days and clear everything. The app is killed, its file
//! is damaged, an old export is read in again, and they move to a new phone. After each of those, and
//! once a month, everything Kairo shows is compared with the model.
//!
//! A life comes from its number alone, so a failure is replayed by it: `KAIRO_LIFE=<number>`. A
//! failing number goes into `LIVES`, where it stays. `KAIRO_LIVES=<how many>` runs more.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::num::NonZeroU32;
use std::path::PathBuf;

use kairo_core::{
    Day, GoalDetails, GoalKind, GoalLength, GoalStatus, Habit, Mood, Opened, PhotoStore, ReactNativeExport,
    Store,
};

/// Always run. Add the number of any life that ever failed.
const LIVES: [u64; 2] = [1, 2];
const YEARS: usize = 12;
const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Clone, PartialEq)]
struct Reminder {
    id: String,
    title: String,
    done: bool,
    minutes: Option<u16>,
}

#[derive(Debug, Clone, PartialEq)]
struct Goal {
    title: String,
    length: usize,
    /// Every day ever logged, true when it was done.
    days: BTreeMap<Day, bool>,
    completed: bool,
}

/// What their Kairo should hold.
#[derive(Debug, Clone, PartialEq, Default)]
struct Model {
    days: BTreeMap<Day, (Mood, String)>,
    checked: BTreeSet<(Day, Habit)>,
    hidden: BTreeSet<Habit>,
    reminders: BTreeMap<Day, Vec<Reminder>>,
    goals: BTreeMap<String, Goal>,
    photos: BTreeMap<Day, Vec<Vec<u8>>>,
}

struct Chance(u64);

impl Chance {
    fn next(&mut self) -> u64 {
        // xorshift64*, written here so the life does not lean on the app's own generator.
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() >> 16) as usize % n
    }

    fn one_in(&mut self, n: usize) -> bool {
        self.below(n) == 0
    }
}

const WORDS: [&str; 12] = [
    "river",
    "work",
    "mum",
    "slept",
    "café",
    "日記",
    "rain",
    "👨‍👩‍👧",
    "gym",
    "late",
    "home",
    "\"quiet\"",
];

struct Life {
    number: u64,
    chance: Chance,
    folder: tempfile::TempDir,
    /// The app's folder now. A kill moves it on, as SQLite shares what it knows of one file inside a process.
    at: PathBuf,
    moved: u32,
    store: Option<Store>,
    photos: PhotoStore,
    model: Model,
    /// The model when the safety copy was last made, while there is one.
    copy: Option<Model>,
    /// An export, what it held, and whether everything was cleared since.
    export: Option<(String, Model, bool)>,
    /// How far the phone's clock is from the truth.
    clock_off: i64,
    now: i64,
    last: Vec<String>,
    happened: BTreeMap<&'static str, u32>,
    /// Every day so far: a reminder can be on one the model knows nothing of.
    lived: Vec<Day>,
}

impl Life {
    fn new(number: u64) -> Life {
        // Memory when there is some to be had: a commit waits for the disk, and there are thousands.
        let folder = tempfile::tempdir_in("/dev/shm")
            .or_else(|_| tempfile::tempdir())
            .unwrap();
        let at = folder.path().join("app0");
        fs::create_dir(&at).unwrap();
        let store = Store::open(&at.join("kairo.db")).unwrap();
        let photos = PhotoStore::open(&at.join("photos")).unwrap();
        Life {
            number,
            chance: Chance(number.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1),
            folder,
            at,
            moved: 0,
            store: Some(store),
            photos,
            model: Model::default(),
            copy: None,
            export: None,
            clock_off: 0,
            now: 1_600_000_000_000,
            last: Vec::new(),
            happened: BTreeMap::new(),
            lived: Vec::new(),
        }
    }

    fn store(&mut self) -> &mut Store {
        self.store.as_mut().unwrap()
    }

    fn did(&mut self, kind: &'static str, what: String) {
        *self.happened.entry(kind).or_default() += 1;
        self.last.push(format!("{kind} {what}"));
        if self.last.len() > 12 {
            self.last.remove(0);
        }
    }

    /// What the phone's clock reads for a change now. Never the same twice, unless it is wrong.
    fn clock(&mut self) -> i64 {
        self.now += 1 + self.chance.below(60_000) as i64;
        self.now + self.clock_off
    }

    fn words(&mut self) -> String {
        let count = 1 + self.chance.below(9);
        let words: Vec<&str> = (0..count)
            .map(|_| WORDS[self.chance.below(WORDS.len())])
            .collect();
        words.join(" ")
    }

    /// One of the last few days most of the time, and now and then a day from any year.
    fn some_day(&mut self, all: &[Day], today: usize) -> Day {
        if self.chance.one_in(3) {
            all[self.chance.below(today + 1)]
        } else {
            all[today - self.chance.below(4.min(today + 1))]
        }
    }

    fn a_day(&mut self, all: &[Day], today: usize) {
        self.now += DAY_MS;
        let day = all[today];
        self.lived.push(day);
        if !self.chance.one_in(7) {
            self.mood(day);
            if self.chance.one_in(2) {
                self.note(day);
            }
        }
        for _ in 0..self.chance.below(3) {
            self.habit(day);
        }
        if self.chance.one_in(6) {
            let earlier = self.some_day(all, today);
            self.mood(earlier);
            self.note(earlier);
            self.habit(earlier);
        }
        if self.chance.one_in(5) {
            self.reminder(day);
        }
        if self.chance.one_in(4) {
            self.goal(day);
        }
        if self.chance.one_in(20) {
            for _ in 0..=self.chance.below(3) {
                self.photo(day);
            }
        }
        if self.chance.one_in(60) {
            let gone = self.some_day(all, today);
            self.remove(gone);
        }
        if self.chance.one_in(90) {
            self.travel_or_set_the_clock();
        }
        // The app is left at the end of most days, which is when the safety copy is made.
        if !self.chance.one_in(5) {
            self.store().keep_copy().unwrap();
            self.copy = Some(self.model.clone());
        }
        match self.chance.below(900) {
            0..=14 => self.killed(),
            15..=19 => self.damaged(),
            20..=24 => self.keep_an_export(),
            25..=29 => self.old_export_read_in_again(),
            30 => self.new_phone(),
            31 => self.clear_everything(),
            _ => {}
        }
        if today.is_multiple_of(30) {
            self.same("at the end of a month");
        }
    }

    fn mood(&mut self, day: Day) {
        let mood = Mood::ALL[self.chance.below(Mood::ALL.len())];
        let at = self.clock();
        self.store().set_mood(day, mood, at).unwrap();
        self.model.days.entry(day).or_insert((mood, String::new())).0 = mood;
        self.did("mood", format!("{} {}", day.key(), mood.as_str()));
    }

    fn note(&mut self, day: Day) {
        let note = if self.chance.one_in(8) {
            String::new()
        } else {
            self.words()
        };
        let at = self.clock();
        let kept = self.store().set_note(day, &note, at).is_ok();
        let held = self.model.days.get_mut(&day);
        assert_eq!(
            kept,
            held.is_some(),
            "a note was taken on a day with no mood, or refused on one with"
        );
        if let Some(held) = held {
            held.1 = note;
        }
        self.did("note", day.key());
    }

    fn habit(&mut self, day: Day) {
        let habit = Habit::ALL[self.chance.below(Habit::ALL.len())];
        let at = self.clock();
        if self.chance.one_in(40) {
            let shown = self.chance.one_in(2);
            self.store().set_habit_tracked(habit, shown, at).unwrap();
            if shown {
                self.model.hidden.remove(&habit);
            } else {
                self.model.hidden.insert(habit);
            }
            self.did("habit shown or hidden", format!("{habit:?} {shown}"));
            return;
        }
        let on = !self.chance.one_in(4);
        self.store().set_habit_checked(day, habit, on, at).unwrap();
        if on {
            self.model.checked.insert((day, habit));
        } else {
            self.model.checked.remove(&(day, habit));
        }
        self.did("habit", format!("{} {habit:?} {on}", day.key()));
    }

    fn reminder(&mut self, day: Day) {
        let at = self.clock();
        let title = self.words();
        let made = self.store().add_reminder(day, &title, "phone", at).unwrap();
        self.model.reminders.entry(day).or_default().push(Reminder {
            id: made.id,
            title,
            done: false,
            minutes: None,
        });
        // And something with one from any day.
        let days: Vec<Day> = self.model.reminders.keys().copied().collect();
        let day = days[self.chance.below(days.len())];
        let which = self.chance.below(self.model.reminders[&day].len());
        let id = self.model.reminders[&day][which].id.clone();
        let at = self.clock();
        match self.chance.below(4) {
            0 => {
                self.store().delete_reminder(&id, at).unwrap();
                let list = self.model.reminders.get_mut(&day).unwrap();
                list.remove(which);
                if list.is_empty() {
                    self.model.reminders.remove(&day);
                }
            }
            1 => {
                let minutes = (!self.chance.one_in(3)).then(|| self.chance.below(1440) as u16);
                self.store().set_reminder_time(&id, minutes, at).unwrap();
                self.model.reminders.get_mut(&day).unwrap()[which].minutes = minutes;
            }
            _ => {
                let done = !self.chance.one_in(3);
                self.store().set_reminder_done(&id, done, at).unwrap();
                self.model.reminders.get_mut(&day).unwrap()[which].done = done;
            }
        }
        self.did("reminder", day.key());
    }

    fn goal(&mut self, day: Day) {
        let at = self.clock();
        let open: Vec<String> = self
            .model
            .goals
            .iter()
            .filter(|(_, goal)| !goal.completed)
            .map(|(id, _)| id.clone())
            .collect();
        if open.len() < 3 && self.chance.one_in(8) || open.is_empty() {
            let (title, length) = (self.words(), 5 + self.chance.below(40));
            let made = self
                .store()
                .create_goal(
                    &GoalDetails::new(GoalKind::Habit, &title),
                    NonZeroU32::new(length as u32).map(GoalLength::Days),
                    "phone",
                    at,
                )
                .unwrap();
            let goal = Goal {
                title,
                length,
                days: BTreeMap::new(),
                completed: false,
            };
            self.model.goals.insert(made.id, goal);
            self.did("goal made", day.key());
            return;
        }
        let id = open[self.chance.below(open.len())].clone();
        if self.chance.one_in(40) {
            self.store().delete_goal(&id, at).unwrap();
            self.model.goals.remove(&id);
            self.did("goal deleted", id);
            return;
        }
        let done = !self.chance.one_in(6);
        self.store()
            .log_goal(&id, day, if done { 1.0 } else { 0.0 }, "", at)
            .unwrap();
        let goal = self.model.goals.get_mut(&id).unwrap();
        goal.days.insert(day, done);
        goal.completed = goal.days.values().filter(|done| **done).count() >= goal.length;
        self.did("goal", format!("{} {done}", day.key()));
    }

    fn photo(&mut self, day: Day) {
        let which = self.chance.below(3);
        if self.chance.one_in(5)
            && let Some(at) = self.photos.photos(day).get(which).cloned()
        {
            assert!(self.photos.remove_one(day, &at).unwrap());
            let left = self.model.photos.get_mut(&day).unwrap();
            left.remove(which);
            if left.is_empty() {
                self.model.photos.remove(&day);
            }
            self.did("photo removed", day.key());
            return;
        }
        let picture = format!("JPEG {} {}", self.number, self.chance.next()).into_bytes();
        let picked = self.folder.path().join("picked.jpg");
        fs::write(&picked, &picture).unwrap();
        let at = self.clock();
        self.photos.add_photo(day, &picked, at).unwrap();
        self.model.photos.entry(day).or_default().push(picture);
        self.did("photo", day.key());
    }

    fn remove(&mut self, day: Day) {
        let at = self.clock();
        let was = self.store().delete_day(day, at).unwrap();
        assert_eq!(was, self.model.days.remove(&day).is_some());
        if was {
            // The copy goes with the day, so nothing can bring it back.
            self.copy = None;
        }
        self.did("day removed", day.key());
    }

    fn travel_or_set_the_clock(&mut self) {
        self.clock_off = match self.chance.below(5) {
            0 => 0,
            1 => 14 * 3_600_000,
            2 => -11 * 3_600_000,
            3 => -400 * DAY_MS,
            _ => 30 * DAY_MS,
        };
        self.did("clock", format!("{} h off", self.clock_off / 3_600_000));
    }

    /// Opens what is in `at` as the app does at launch.
    fn open(&mut self) -> Opened {
        let (mut store, opened) = Store::open_or_rescue(&self.at.join("kairo.db")).unwrap();
        self.photos = PhotoStore::open(&self.at.join("photos")).unwrap();
        self.photos.remove_named(&store.photos_owed().unwrap()).unwrap();
        store.photos_settled().unwrap();
        self.store = Some(store);
        opened
    }

    /// The files as they are this moment, in a new place, with nothing closed: what a kill leaves.
    fn move_on(&mut self) {
        self.moved += 1;
        let next = self.folder.path().join(format!("app{}", self.moved));
        fs::create_dir_all(next.join("photos")).unwrap();
        for file in fs::read_dir(&self.at).unwrap() {
            let file = file.unwrap();
            let name = file.file_name().into_string().unwrap();
            if file.path().is_file() && !name.ends_with("-shm") {
                fs::copy(file.path(), next.join(&name)).unwrap();
            }
        }
        for photo in fs::read_dir(self.at.join("photos")).unwrap() {
            let photo = photo.unwrap();
            fs::copy(photo.path(), next.join("photos").join(photo.file_name())).unwrap();
        }
        self.store = None;
        fs::remove_dir_all(&self.at).unwrap();
        self.at = next;
    }

    fn killed(&mut self) {
        // Half a photo and half a copy, as a kill can leave them.
        fs::write(self.at.join("photos/2026-01-01.5.jpg.part"), b"JP").unwrap();
        fs::write(self.at.join("kairo.db-copy-coming"), b"SQLite f").unwrap();
        self.move_on();
        assert_eq!(self.open(), Opened::AsKept);
        self.did("killed", String::new());
        self.same("after a kill");
    }

    fn damaged(&mut self) {
        self.move_on();
        // Folded first, so the damage is not mended from the log.
        drop(Store::open(&self.at.join("kairo.db")).unwrap());
        let path = self.at.join("kairo.db");
        let mut bytes = fs::read(&path).unwrap();
        let from = if self.chance.one_in(2) { 0 } else { bytes.len() / 2 };
        let to = (from + 9_000).min(bytes.len());
        bytes[from..to].fill(0x5a);
        fs::write(&path, bytes).unwrap();
        // Damage can fall where nothing is kept, and then the file is sound. So either Kairo went back
        // to its copy, or everything is still there: `same` below finds a change nobody noticed.
        let went_back = match self.copy.clone() {
            Some(kept) => {
                let back = self.open() != Opened::AsKept;
                if back {
                    // Photos are files of their own, and none was damaged.
                    self.model = Model {
                        photos: self.model.photos.clone(),
                        ..kept
                    };
                }
                back
            }
            None => {
                let lost = Store::open_or_rescue(&path).is_err();
                if lost {
                    // Nothing can bring it back: a new Kairo, and the photos with it.
                    fs::remove_dir_all(&self.at).unwrap();
                    fs::create_dir(&self.at).unwrap();
                    self.model = Model::default();
                }
                self.open();
                lost
            }
        };
        assert!(went_back || from > 0, "a file with no beginning was called sound");
        // An export's times can be ahead of a store that went back, so it is no longer an old one.
        self.export = None;
        if went_back {
            self.did("damaged", String::new());
        }
        self.same("after its file was damaged");
    }

    fn keep_an_export(&mut self) {
        let at = self.clock();
        let text = self.store().export(at).unwrap();
        self.export = Some((text, self.model.clone(), false));
        self.did("export", String::new());
    }

    /// Nothing in an old file is newer than what is here, so nothing changes: not a day removed
    /// since, not a habit cleared since. After Clear All Data it is what brings the days back.
    fn old_export_read_in_again(&mut self) {
        let Some((text, held, cleared)) = self.export.clone() else {
            return;
        };
        let file = ReactNativeExport::parse(&text).unwrap();
        assert_eq!(file.left_out.unreadable, 0);
        // A day the file still has goes first, so the file always has one that must not come back.
        let which = self.chance.below(held.days.len().max(1));
        if let Some(day) = held.days.keys().nth(which).copied() {
            self.remove(day);
        }
        if cleared {
            self.clear_everything();
        }
        self.store().import(&file).unwrap();
        if cleared {
            self.model = Model {
                photos: BTreeMap::new(),
                ..held
            };
        }
        self.did("old export read in", format!("cleared since: {cleared}"));
        self.same("after an old export was read in again");
    }

    /// Everything but the photos goes over, through the file a person carries.
    fn new_phone(&mut self) {
        let at = self.clock();
        let text = self.store().export(at).unwrap();
        self.moved += 1;
        self.at = self.folder.path().join(format!("app{}", self.moved));
        fs::create_dir(&self.at).unwrap();
        self.open();
        self.store()
            .import(&ReactNativeExport::parse(&text).unwrap())
            .unwrap();
        self.model.photos = BTreeMap::new();
        self.copy = None;
        self.export = None;
        self.did("new phone", String::new());
        self.same("on a new phone");
    }

    fn clear_everything(&mut self) {
        let names = self.photos.names().unwrap();
        self.store().clear_all_owing(&names).unwrap();
        self.model = Model::default();
        self.copy = None;
        if let Some((_, _, cleared)) = &mut self.export {
            *cleared = true;
        }
        // The app is killed before the photos went, and the next open finishes it.
        self.move_on();
        assert_eq!(self.open(), Opened::AsKept);
        self.did("cleared everything", String::new());
        self.same("after everything was cleared");
    }

    /// Everything Kairo shows, read back through the calls the app makes.
    fn shown(&mut self) -> Model {
        let mut shown = Model::default();
        let store = self.store.as_ref().unwrap();
        for entry in store.journal(None, u32::MAX).unwrap() {
            shown.days.insert(entry.day, (entry.mood, entry.note));
        }
        let (first, last) = (
            Day::parse("2000-01-01").unwrap(),
            Day::parse("2099-12-31").unwrap(),
        );
        shown.checked = store.checked_between(first, last).unwrap();
        shown.hidden = store
            .habits_for(first)
            .unwrap()
            .into_iter()
            .filter(|habit| !habit.tracked)
            .map(|habit| habit.habit)
            .collect();
        for day in &self.lived {
            let list: Vec<Reminder> = store
                .reminders_for(*day)
                .unwrap()
                .into_iter()
                .map(|kept| Reminder {
                    id: kept.id,
                    title: kept.title,
                    done: kept.done,
                    minutes: kept.remind_minutes,
                })
                .collect();
            if !list.is_empty() {
                shown.reminders.insert(*day, list);
            }
        }
        for goal in store.goals().unwrap() {
            let days = store.goal_logs(&goal.id).unwrap();
            let Some(GoalLength::Days(length)) = goal.length else {
                panic!("a goal lost its length")
            };
            shown.goals.insert(
                goal.id,
                Goal {
                    title: goal.details.title,
                    length: length.get() as usize,
                    days: days.into_iter().map(|log| (log.day, log.value > 0.0)).collect(),
                    completed: matches!(goal.status, GoalStatus::Completed { .. }),
                },
            );
        }
        for day in self.photos.days() {
            let pictures = self
                .photos
                .photos(day)
                .iter()
                .map(|at| fs::read(at).unwrap())
                .collect();
            shown.photos.insert(day, pictures);
        }
        shown
    }

    fn same(&mut self, when: &str) {
        let shown = self.shown();
        let model = &self.model;
        let life = format!(
            "life {}, {when}; the last things done: {:#?}",
            self.number, self.last
        );
        for (day, held) in &model.days {
            assert_eq!(shown.days.get(day), Some(held), "{} in {life}", day.key());
        }
        assert_eq!(shown.days.len(), model.days.len(), "days nobody wrote, in {life}");
        assert!(shown.checked == model.checked, "habits checked, in {life}");
        assert_eq!(shown.hidden, model.hidden, "habits hidden, in {life}");
        assert!(shown.reminders == model.reminders, "reminders, in {life}");
        assert!(shown.goals == model.goals, "goals, in {life}");
        assert!(shown.photos == model.photos, "photos, in {life}");
        let years: BTreeSet<i32> = model.days.keys().map(|day| day.year()).collect();
        let store = self.store.as_ref().unwrap();
        for year in years {
            let map: BTreeMap<Day, Mood> = store.year(year).unwrap().into_iter().collect();
            let held = model.days.iter().filter(|(day, _)| day.year() == year);
            assert!(
                map == held.map(|(day, (mood, _))| (*day, *mood)).collect(),
                "{year}'s map, in {life}"
            );
        }
    }
}

fn live(number: u64) -> BTreeMap<&'static str, u32> {
    let mut all = vec![Day::parse("2014-02-27").unwrap()];
    while all.len() < YEARS * 365 + 3 {
        all.push(all.last().unwrap().next().unwrap());
    }
    let mut life = Life::new(number);
    for today in 0..all.len() {
        life.a_day(&all, today);
    }
    life.same("at the end");
    life.store().sound().unwrap();
    life.happened
}

#[test]
fn twelve_years_hold_what_was_put_in() {
    let numbers: Vec<u64> = if let Ok(one) = std::env::var("KAIRO_LIFE") {
        vec![one.parse().unwrap()]
    } else {
        let more = std::env::var("KAIRO_LIVES").map_or(0, |n| n.parse().unwrap());
        LIVES.into_iter().chain(100..100 + more).collect()
    };
    let one = numbers.len() == 1;
    let mut happened: BTreeMap<&str, u32> = BTreeMap::new();
    for number in numbers {
        for (what, times) in live(number) {
            *happened.entry(what).or_default() += times;
        }
    }
    println!("{happened:?}");
    // A life in which these never happened proves nothing about them.
    for what in [
        "mood",
        "note",
        "habit",
        "reminder",
        "goal",
        "photo",
        "day removed",
        "clock",
        "killed",
        "damaged",
        "old export read in",
        "new phone",
        "cleared everything",
    ] {
        assert!(
            one || happened.get(what).is_some_and(|times| *times > 0),
            "nobody ever: {what}"
        );
    }
}
