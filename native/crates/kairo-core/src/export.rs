//! Export My Data: everything Kairo keeps about days, habits, reminders and goals, as one file the
//! person owns.
//!
//! The file is the React Native Kairo's own export format, so either app can read the other's, and
//! reading it back here is the import that already guards every field. Each part keeps the time it
//! last changed, so a file read in later merges as two phones would and undoes nothing newer.
//! Photos stay on this phone (decision 24) and are not in the file.

use serde_json::{Map, Value, json};

use crate::import::{
    CHANGE_CLOCK_KEY, DAY_REMINDERS_PREFIX, ENTRIES_KEY, FORMAT_REVISION, GOALS_KEY, HABIT_CHANGES_KEY,
    HABITS_KEY, KIND, MADE_UP_KEY, TRACKED_KEY, TRACKED_TIMES_KEY,
};
use crate::{CoreError, Habit, Store};

impl Store {
    /// The file's text. `made_at_ms` is when it was made, on the wall clock.
    pub fn export(&self, made_at_ms: i64) -> Result<String, CoreError> {
        let mut kv = Map::new();
        let mut put = |key: String, value: Value| {
            kv.insert(key, Value::String(value.to_string()));
        };

        let mut entries = Map::new();
        let mut statement = self.conn.prepare(
            "SELECT date, mood, note, created_at_ms, updated_at_ms, mood_at_ms, note_at_ms
             FROM mood_entries ORDER BY date",
        )?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let date: String = row.get(0)?;
            entries.insert(
                date.clone(),
                json!({
                    "date": date,
                    "mood": row.get::<_, String>(1)?,
                    "note": row.get::<_, String>(2)?,
                    "createdAt": row.get::<_, i64>(3)?,
                    "updatedAt": row.get::<_, i64>(4)?,
                    "moodAt": row.get::<_, i64>(5)?,
                    "noteAt": row.get::<_, i64>(6)?,
                }),
            );
        }
        put(ENTRIES_KEY.to_owned(), Value::Object(entries));

        // Check-offs by day, each day's habits in the catalog's order, as the React Native app keeps them.
        let mut selections: Map<String, Value> = Map::new();
        let mut statement = self
            .conn
            .prepare("SELECT date, habit_id, checked, changed_at_ms FROM habit_checks ORDER BY date")?;
        let mut rows = statement.query([])?;
        let mut by_day: std::collections::BTreeMap<String, Vec<Habit>> = std::collections::BTreeMap::new();
        // When each was last checked or cleared, clears among them. The React Native app kept no time
        // for either, so this is Kairo's own, beside the list it knows.
        let mut changes: std::collections::BTreeMap<String, Map<String, Value>> =
            std::collections::BTreeMap::new();
        while let Some(row) = rows.next()? {
            // An id from a newer build stays in the database and out of the file.
            let Ok(habit) = Habit::parse(&row.get::<_, String>(1)?) else {
                continue;
            };
            let (date, checked): (String, bool) = (row.get(0)?, row.get(2)?);
            changes.entry(date.clone()).or_default().insert(
                habit.id().to_owned(),
                json!({ "checked": checked, "at": row.get::<_, i64>(3)? }),
            );
            if checked {
                by_day.entry(date).or_default().push(habit);
            }
        }
        put(HABIT_CHANGES_KEY.to_owned(), json!(changes));
        for (date, checked) in by_day {
            let ids: Vec<&str> = Habit::ALL
                .iter()
                .filter(|habit| checked.contains(habit))
                .map(|habit| habit.id())
                .collect();
            selections.insert(date, json!(ids));
        }
        put(
            HABITS_KEY.to_owned(),
            json!({ "v": 3, "selections": selections, "toggleTotals": {} }),
        );

        // Which habits show, and when each switch happened. A habit never switched shows.
        let mut hidden = Vec::new();
        let mut times = Map::new();
        let mut statement = self
            .conn
            .prepare("SELECT habit_id, tracked, switched_at_ms FROM habit_tracking ORDER BY habit_id")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let Ok(habit) = Habit::parse(&row.get::<_, String>(0)?) else {
                continue;
            };
            if !row.get::<_, bool>(1)? {
                hidden.push(habit);
            }
            times.insert(habit.id().to_owned(), json!(row.get::<_, i64>(2)?));
        }
        let shown: Vec<&str> = Habit::ALL
            .iter()
            .filter(|habit| !hidden.contains(habit))
            .map(|habit| habit.id())
            .collect();
        put(TRACKED_KEY.to_owned(), json!(shown));
        put(TRACKED_TIMES_KEY.to_owned(), Value::Object(times));

        // One list per day, in the day's order. Deleted reminders are not in the file.
        let mut statement = self.conn.prepare(
            "SELECT date, id, title, done, remind_minutes, sort_index, created_at_ms, done_at_ms, remind_at_ms, order_at_ms
             FROM reminders WHERE deleted_at_ms IS NULL ORDER BY date, sort_index, created_at_ms, id",
        )?;
        let mut rows = statement.query([])?;
        let mut lists: std::collections::BTreeMap<String, Vec<Value>> = std::collections::BTreeMap::new();
        while let Some(row) = rows.next()? {
            lists.entry(row.get(0)?).or_default().push(json!({
                "id": row.get::<_, String>(1)?,
                "title": row.get::<_, String>(2)?,
                "done": row.get::<_, bool>(3)?,
                "reminderMinutes": row.get::<_, Option<u16>>(4)?,
                "sortIndex": row.get::<_, i64>(5)?,
                "createdAt": row.get::<_, i64>(6)?,
                "doneAt": row.get::<_, i64>(7)?,
                "remindAt": row.get::<_, i64>(8)?,
                "orderAt": row.get::<_, i64>(9)?,
            }));
        }
        for (date, items) in lists {
            put(format!("{DAY_REMINDERS_PREFIX}{date}"), Value::Array(items));
        }

        put(GOALS_KEY.to_owned(), self.goals_record()?);

        put(CHANGE_CLOCK_KEY.to_owned(), json!(self.change_clock()?.last_ms()));

        let mut file = json!({
            "kind": KIND,
            "formatRevision": FORMAT_REVISION,
            "exportedAtMs": made_at_ms,
            "kv": kv,
        });
        if self.is_made_up()? {
            file[MADE_UP_KEY] = json!(true);
        }
        Ok(file.to_string())
    }
}
