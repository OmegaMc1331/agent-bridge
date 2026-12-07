use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use parking_lot::Mutex;

use crate::error::ApiError;

pub const READ_RATE: f64 = 50.0;
pub const READ_BURST: f64 = 100.0;
pub const INGEST_RATE: f64 = 20.0;
pub const INGEST_BURST: f64 = 40.0;
pub const CONCURRENT_PER_CALLER: usize = 8;
pub const CONCURRENT: usize = 64;
pub const SUBSCRIPTIONS_PER_TOKEN: usize = 10;
pub const SUBSCRIPTIONS: usize = 100;
const SWEEP: std::time::Duration = std::time::Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Class {
    Read,
    Ingest,
}

impl Class {
    const fn rate(self) -> (f64, f64) {
        match self {
            Self::Read => (READ_RATE, READ_BURST),
            Self::Ingest => (INGEST_RATE, INGEST_BURST),
        }
    }
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct LimitStats {
    pub requests_running: usize,
    pub rate_buckets: usize,
}

struct Bucket {
    tokens: f64,
    at: Instant,
}

#[derive(Default)]
struct State {
    buckets: HashMap<(String, Class), Bucket>,
    swept: Option<Instant>,
    running: HashMap<String, usize>,
    running_total: usize,
    subscriptions: HashMap<String, usize>,
    subscriptions_total: usize,
}

// Each caller gets a rate per kind of request and a number of requests at
// once; all callers together get a ceiling. Nothing waits: a request over a
// limit is refused at once with 429, so a busy integration cannot hold up the
// daemon or the terminals.
#[derive(Default, Clone)]
pub struct Limits {
    state: Arc<Mutex<State>>,
}

pub struct Admitted {
    state: Arc<Mutex<State>>,
    caller: String,
}

pub struct Subscribed {
    state: Arc<Mutex<State>>,
    caller: String,
}

impl Limits {
    pub fn admit(&self, caller: &str, class: Class) -> Result<Admitted, ApiError> {
        let mut state = self.state.lock();
        let now = Instant::now();
        let (rate, burst) = class.rate();
        // A bucket that has filled up again is the same as no bucket, so
        // dropping it lets no caller send more than its rate.
        if state
            .swept
            .is_none_or(|swept| now.duration_since(swept) >= SWEEP)
        {
            state.swept = Some(now);
            state.buckets.retain(|(_, class), bucket| {
                let (rate, burst) = class.rate();
                bucket.tokens + now.duration_since(bucket.at).as_secs_f64() * rate < burst
            });
        }
        let running = state.running.get(caller).copied().unwrap_or(0);
        if running >= CONCURRENT_PER_CALLER {
            return Err(ApiError::too_many(
                "too_many_concurrent_requests",
                format!("at most {CONCURRENT_PER_CALLER} requests of one token run at once"),
                1,
            ));
        }
        if state.running_total >= CONCURRENT {
            return Err(ApiError::too_many(
                "integration_api_busy",
                "the integration API is answering as many requests as it allows; try again",
                1,
            ));
        }
        let bucket = state
            .buckets
            .entry((caller.to_owned(), class))
            .or_insert(Bucket {
                tokens: burst,
                at: now,
            });
        bucket.tokens =
            (bucket.tokens + now.duration_since(bucket.at).as_secs_f64() * rate).min(burst);
        bucket.at = now;
        if bucket.tokens < 1.0 {
            return Err(ApiError::too_many(
                "rate_limited",
                format!(
                    "this token sends more than {rate:.0} {} per second",
                    match class {
                        Class::Read => "requests",
                        Class::Ingest => "agent events",
                    }
                ),
                1,
            ));
        }
        bucket.tokens -= 1.0;
        *state.running.entry(caller.to_owned()).or_default() += 1;
        state.running_total += 1;
        Ok(Admitted {
            state: Arc::clone(&self.state),
            caller: caller.to_owned(),
        })
    }

    pub fn subscribe(&self, caller: &str) -> Result<Subscribed, ApiError> {
        let mut state = self.state.lock();
        let mine = state.subscriptions.get(caller).copied().unwrap_or(0);
        if mine >= SUBSCRIPTIONS_PER_TOKEN {
            return Err(ApiError::too_many(
                "too_many_subscriptions",
                format!(
                    "a token follows the event stream at most {SUBSCRIPTIONS_PER_TOKEN} times at once"
                ),
                5,
            ));
        }
        if state.subscriptions_total >= SUBSCRIPTIONS {
            return Err(ApiError::too_many(
                "too_many_subscriptions",
                "the event stream has as many followers as it allows",
                5,
            ));
        }
        *state.subscriptions.entry(caller.to_owned()).or_default() += 1;
        state.subscriptions_total += 1;
        Ok(Subscribed {
            state: Arc::clone(&self.state),
            caller: caller.to_owned(),
        })
    }

    pub fn subscriptions(&self) -> usize {
        self.state.lock().subscriptions_total
    }

    pub fn stats(&self) -> LimitStats {
        let state = self.state.lock();
        LimitStats {
            requests_running: state.running_total,
            rate_buckets: state.buckets.len(),
        }
    }
}

fn release(counts: &mut HashMap<String, usize>, caller: &str) {
    if let Some(count) = counts.get_mut(caller) {
        *count -= 1;
        if *count == 0 {
            counts.remove(caller);
        }
    }
}

impl Drop for Admitted {
    fn drop(&mut self) {
        let mut state = self.state.lock();
        release(&mut state.running, &self.caller);
        state.running_total -= 1;
    }
}

impl Drop for Subscribed {
    fn drop(&mut self) {
        let mut state = self.state.lock();
        release(&mut state.subscriptions, &self.caller);
        state.subscriptions_total -= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_caller_is_refused_beyond_its_burst_and_its_concurrency() {
        let limits = Limits::default();
        let mut held = Vec::new();
        for _ in 0..CONCURRENT_PER_CALLER {
            held.push(limits.admit("a", Class::Read).expect("admitted"));
        }
        let refused = limits.admit("a", Class::Read).err().expect("refused");
        assert_eq!(refused.code(), "too_many_concurrent_requests");
        assert!(
            limits.admit("b", Class::Read).is_ok(),
            "another caller is not affected"
        );
        held.clear();
        let mut admitted = 0;
        while limits.admit("a", Class::Ingest).is_ok() {
            admitted += 1;
            assert!(admitted <= 1000);
        }
        assert!((INGEST_BURST as usize..=INGEST_BURST as usize + 2).contains(&admitted));
        assert!(
            limits.admit("a", Class::Read).is_ok(),
            "reads have their own rate"
        );
    }

    #[test]
    fn idle_buckets_are_dropped_but_a_limited_caller_stays_limited() {
        let limits = Limits::default();
        while limits.admit("busy", Class::Read).is_ok() {}
        for caller in 0..100 {
            drop(limits.admit(&format!("caller {caller}"), Class::Read));
        }
        std::thread::sleep(SWEEP);
        drop(limits.admit("sweeper", Class::Read));
        assert!(
            limits
                .state
                .lock()
                .buckets
                .contains_key(&("busy".to_owned(), Class::Read)),
            "a caller over its rate is not forgotten while its bucket refills"
        );
        std::thread::sleep(std::time::Duration::from_millis(2100));
        drop(limits.admit("late", Class::Read));
        assert!(
            limits.state.lock().buckets.len() <= 2,
            "only buckets still refilling are kept"
        );
    }

    #[test]
    fn subscriptions_are_counted_until_dropped() {
        let limits = Limits::default();
        let held: Vec<_> = (0..SUBSCRIPTIONS_PER_TOKEN)
            .map(|_| limits.subscribe("a").expect("subscribed"))
            .collect();
        assert!(limits.subscribe("a").is_err());
        assert_eq!(limits.subscriptions(), SUBSCRIPTIONS_PER_TOKEN);
        drop(held);
        assert_eq!(limits.subscriptions(), 0);
        assert!(limits.subscribe("a").is_ok());
    }
}
