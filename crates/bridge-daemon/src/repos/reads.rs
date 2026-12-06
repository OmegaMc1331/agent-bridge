use std::any::Any;
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use bridge_core::model::{RepositoryId, WorktreeId, now_ms};
use parking_lot::Mutex;
use serde::Serialize;
use tokio::sync::watch;

use crate::error::ApiError;

const MAX_ENTRIES: usize = 256;
const MAX_WEIGHT: usize = 32 << 20;
const IDLE_ENTRY: Duration = Duration::from_secs(300);
const MAX_PENDING: usize = 64;
const MAX_PENDING_PER_PLACE: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum ReadKey {
    Status(WorktreeId),
    Diff {
        worktree: WorktreeId,
        staged: bool,
        paths: Vec<String>,
    },
    History {
        repository: RepositoryId,
        start: String,
        skip: usize,
        limit: usize,
    },
    References(RepositoryId),
    Shallow(RepositoryId),
}

impl ReadKey {
    fn worktree(&self) -> Option<WorktreeId> {
        match self {
            Self::Status(id) | Self::Diff { worktree: id, .. } => Some(*id),
            _ => None,
        }
    }

    fn repository(&self) -> Option<RepositoryId> {
        match self {
            Self::References(id) | Self::Shallow(id) => Some(*id),
            _ => None,
        }
    }

    fn place(&self) -> Place {
        match self {
            Self::Status(id) | Self::Diff { worktree: id, .. } => Place::Worktree(*id),
            Self::History { repository: id, .. } | Self::References(id) | Self::Shallow(id) => {
                Place::Repository(*id)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    Worktree(WorktreeId),
    Repository(RepositoryId),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Freshness {
    // Any result observed at most this long ago, or one being computed now.
    Recent(Duration),
    // Only a result whose observation started after the request arrived.
    Fresh,
}

pub struct Shared<T> {
    pub value: Arc<T>,
    pub observed_at: i64,
}

type Value = Arc<dyn Any + Send + Sync>;
type Outcome = Arc<Result<Stored, ApiError>>;

#[derive(Clone)]
struct Stored {
    value: Value,
    started: Instant,
    observed_at: i64,
    weight: usize,
}

// The slot keeps the sender, not a receiver, so the computation can see when
// every client waiting for it has gone.
struct Flight {
    started: Instant,
    epoch: u64,
    outcome: Arc<watch::Sender<Option<Outcome>>>,
}

#[derive(Default)]
struct Slot {
    value: Option<Stored>,
    running: Option<Flight>,
    epoch: u64,
    used: Option<Instant>,
}

#[derive(Default)]
struct Counters {
    requests: AtomicU64,
    computed: AtomicU64,
    shared: AtomicU64,
    cached: AtomicU64,
    failed: AtomicU64,
    evicted: AtomicU64,
    refused: AtomicU64,
    cancelled: AtomicU64,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct ReadStats {
    pub requests: u64,
    pub computed: u64,
    pub shared: u64,
    pub cached: u64,
    pub failed: u64,
    pub evicted: u64,
    pub refused: u64,
    pub cancelled: u64,
    pub pending: usize,
    pub entries: usize,
    pub weight_bytes: usize,
}

#[derive(Default)]
pub struct Reads {
    slots: Arc<Mutex<HashMap<ReadKey, Slot>>>,
    counters: Arc<Counters>,
}

enum Next {
    Done(Stored),
    Join(watch::Receiver<Option<Outcome>>),
    WaitThenRetry(watch::Receiver<Option<Outcome>>),
    Busy,
}

impl Reads {
    pub async fn read<T, F, Fut>(
        &self,
        key: ReadKey,
        freshness: Freshness,
        weigh: fn(&T) -> usize,
        compute: F,
    ) -> Result<Shared<T>, ApiError>
    where
        T: Send + Sync + 'static,
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, ApiError>> + Send + 'static,
    {
        self.counters.requests.fetch_add(1, Ordering::Relaxed);
        let asked = Instant::now();
        let mut compute = Some(compute);
        loop {
            let next = self.next(&key, freshness, asked, weigh, &mut compute);
            let mut outcome = match next {
                Next::Done(stored) => return Ok(downcast(&stored)),
                Next::Join(outcome) => outcome,
                Next::WaitThenRetry(mut outcome) => {
                    let _ = outcome.wait_for(Option::is_some).await;
                    continue;
                }
                Next::Busy => {
                    self.counters.refused.fetch_add(1, Ordering::Relaxed);
                    return Err(ApiError::too_many(
                        "git_reads_busy",
                        "too many different Git reads are waiting; try again shortly",
                        1,
                    ));
                }
            };
            let result = match outcome.wait_for(Option::is_some).await {
                Ok(outcome) => outcome.clone(),
                Err(_) => None,
            };
            // A read is dropped when its last waiting client leaves; a client
            // that joined at that moment starts it again.
            let Some(result) = result else {
                if compute.is_some() {
                    continue;
                }
                return Err(ApiError::internal(
                    "a shared Git read stopped before it finished",
                ));
            };
            return match result.as_ref() {
                Ok(stored) => Ok(downcast(stored)),
                Err(error) => Err(error.clone()),
            };
        }
    }

    fn next<T, F, Fut>(
        &self,
        key: &ReadKey,
        freshness: Freshness,
        asked: Instant,
        weigh: fn(&T) -> usize,
        compute: &mut Option<F>,
    ) -> Next
    where
        T: Send + Sync + 'static,
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, ApiError>> + Send + 'static,
    {
        let mut slots = self.slots.lock();
        let slot = slots.entry(key.clone()).or_default();
        slot.used = Some(Instant::now());
        if let Some(stored) = &slot.value
            && accepts(freshness, asked, stored.started)
        {
            self.counters.cached.fetch_add(1, Ordering::Relaxed);
            return Next::Done(stored.clone());
        }
        if let Some(flight) = &slot.running {
            let joinable = match freshness {
                Freshness::Recent(_) => flight.epoch == slot.epoch,
                Freshness::Fresh => flight.started >= asked,
            };
            if joinable {
                self.counters.shared.fetch_add(1, Ordering::Relaxed);
                return Next::Join(flight.outcome.subscribe());
            }
            return Next::WaitThenRetry(flight.outcome.subscribe());
        }
        let place = key.place();
        let (pending, here) = slots
            .iter()
            .filter(|(_, slot)| slot.running.is_some())
            .fold((0, 0), |(all, here), (other, _)| {
                (all + 1, here + usize::from(other.place() == place))
            });
        if pending >= MAX_PENDING || here >= MAX_PENDING_PER_PLACE {
            return Next::Busy;
        }
        let slot = slots.entry(key.clone()).or_default();
        let Some(compute) = compute.take() else {
            unreachable!("a read starts at most one computation, and then only joins it");
        };
        let (sender, outcome) = watch::channel(None);
        let sender = Arc::new(sender);
        let started = Instant::now();
        let epoch = slot.epoch;
        slot.running = Some(Flight {
            started,
            epoch,
            outcome: Arc::clone(&sender),
        });
        self.counters.computed.fetch_add(1, Ordering::Relaxed);
        let slots_handle = Arc::clone(&self.slots);
        let counters = Arc::clone(&self.counters);
        let owned_key = key.clone();
        // The computation runs on its own task, so a client that disconnects
        // does not cancel a read other clients are waiting for.
        tokio::spawn(async move {
            let computed = tokio::select! {
                computed = compute() => Some(computed),
                () = sender.closed() => None,
            };
            let Some(computed) = computed else {
                counters.cancelled.fetch_add(1, Ordering::Relaxed);
                let mut slots = slots_handle.lock();
                if let Some(slot) = slots.get_mut(&owned_key)
                    && slot
                        .running
                        .as_ref()
                        .is_some_and(|flight| flight.started == started)
                {
                    slot.running = None;
                }
                trim(&mut slots, &counters);
                return;
            };
            let result = computed.map(|value| {
                let weight = weigh(&value);
                Stored {
                    value: Arc::new(value),
                    started,
                    observed_at: now_ms(),
                    weight,
                }
            });
            if result.is_err() {
                counters.failed.fetch_add(1, Ordering::Relaxed);
            }
            let outcome = Arc::new(result);
            {
                let mut slots = slots_handle.lock();
                if let Some(slot) = slots.get_mut(&owned_key) {
                    if slot
                        .running
                        .as_ref()
                        .is_some_and(|flight| flight.started == started)
                    {
                        slot.running = None;
                    }
                    if let Ok(stored) = outcome.as_ref()
                        && slot.epoch == epoch
                        && slot
                            .value
                            .as_ref()
                            .is_none_or(|current| current.started < stored.started)
                    {
                        slot.value = Some(stored.clone());
                    }
                }
                trim(&mut slots, &counters);
            }
            let _ = sender.send(Some(outcome));
        });
        Next::Join(outcome)
    }

    pub fn invalidate_worktree(&self, id: WorktreeId) {
        self.invalidate(|key| key.worktree() == Some(id));
    }

    pub fn invalidate_repository(&self, id: RepositoryId) {
        self.invalidate(|key| key.repository() == Some(id));
    }

    fn invalidate(&self, matches: impl Fn(&ReadKey) -> bool) {
        let mut slots = self.slots.lock();
        for (key, slot) in slots.iter_mut() {
            if matches(key) {
                slot.value = None;
                slot.epoch += 1;
            }
        }
    }

    pub fn stats(&self) -> ReadStats {
        let slots = self.slots.lock();
        let counters = &self.counters;
        ReadStats {
            requests: counters.requests.load(Ordering::Relaxed),
            computed: counters.computed.load(Ordering::Relaxed),
            shared: counters.shared.load(Ordering::Relaxed),
            cached: counters.cached.load(Ordering::Relaxed),
            failed: counters.failed.load(Ordering::Relaxed),
            evicted: counters.evicted.load(Ordering::Relaxed),
            refused: counters.refused.load(Ordering::Relaxed),
            cancelled: counters.cancelled.load(Ordering::Relaxed),
            pending: slots.values().filter(|slot| slot.running.is_some()).count(),
            entries: slots.values().filter(|slot| slot.value.is_some()).count(),
            weight_bytes: slots
                .values()
                .filter_map(|slot| slot.value.as_ref().map(|stored| stored.weight))
                .sum(),
        }
    }
}

fn accepts(freshness: Freshness, asked: Instant, started: Instant) -> bool {
    match freshness {
        Freshness::Recent(limit) => started.elapsed() <= limit,
        Freshness::Fresh => started >= asked,
    }
}

fn downcast<T: Send + Sync + 'static>(stored: &Stored) -> Shared<T> {
    let value = Arc::clone(&stored.value)
        .downcast::<T>()
        .unwrap_or_else(|_| unreachable!("each read key always holds the same type"));
    Shared {
        value,
        observed_at: stored.observed_at,
    }
}

fn trim(slots: &mut HashMap<ReadKey, Slot>, counters: &Counters) {
    slots.retain(|_, slot| {
        slot.running.is_some()
            || slot.value.is_some() && slot.used.is_some_and(|used| used.elapsed() < IDLE_ENTRY)
    });
    let mut weight: usize = slots
        .values()
        .filter_map(|slot| slot.value.as_ref().map(|stored| stored.weight))
        .sum();
    let mut count = slots.values().filter(|slot| slot.value.is_some()).count();
    while weight > MAX_WEIGHT || count > MAX_ENTRIES {
        let Some(oldest) = slots
            .iter()
            .filter(|(_, slot)| slot.value.is_some())
            .min_by_key(|(_, slot)| slot.used)
            .map(|(key, _)| key.clone())
        else {
            break;
        };
        if let Some(slot) = slots.get_mut(&oldest)
            && let Some(stored) = slot.value.take()
        {
            weight -= stored.weight;
            count -= 1;
            counters.evicted.fetch_add(1, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use uuid::Uuid;

    fn counted(
        runs: &Arc<AtomicUsize>,
        delay: Duration,
        value: u32,
    ) -> impl FnOnce() -> std::pin::Pin<Box<dyn Future<Output = Result<u32, ApiError>> + Send>>
    + Send
    + 'static {
        let runs = Arc::clone(runs);
        move || {
            Box::pin(async move {
                runs.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(delay).await;
                Ok(value)
            })
        }
    }

    fn one(_: &u32) -> usize {
        4
    }

    #[tokio::test]
    async fn identical_concurrent_reads_run_once() {
        let reads = Arc::new(Reads::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let key = ReadKey::Status(Uuid::new_v4());
        let tasks: Vec<_> = (0..10)
            .map(|_| {
                let reads = Arc::clone(&reads);
                let compute = counted(&runs, Duration::from_millis(50), 7);
                let key = key.clone();
                tokio::spawn(async move {
                    reads
                        .read(key, Freshness::Recent(Duration::from_secs(1)), one, compute)
                        .await
                        .map(|shared| *shared.value)
                })
            })
            .collect();
        for task in tasks {
            assert_eq!(task.await.unwrap().unwrap(), 7);
        }
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        let stats = reads.stats();
        assert_eq!((stats.requests, stats.computed), (10, 1));
        assert_eq!(stats.shared + stats.cached, 9);
    }

    #[tokio::test]
    async fn a_fresh_read_never_gets_a_result_observed_before_it_asked() {
        let reads = Arc::new(Reads::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let key = ReadKey::Status(Uuid::new_v4());
        let first = {
            let reads = Arc::clone(&reads);
            let compute = counted(&runs, Duration::from_millis(100), 1);
            let key = key.clone();
            tokio::spawn(async move {
                reads
                    .read(key, Freshness::Recent(Duration::from_secs(1)), one, compute)
                    .await
                    .map(|shared| *shared.value)
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        let fresh: Vec<_> = (0..5)
            .map(|_| {
                let reads = Arc::clone(&reads);
                let compute = counted(&runs, Duration::from_millis(30), 2);
                let key = key.clone();
                tokio::spawn(async move {
                    reads
                        .read(key, Freshness::Fresh, one, compute)
                        .await
                        .map(|shared| *shared.value)
                })
            })
            .collect();
        assert_eq!(first.await.unwrap().unwrap(), 1);
        for task in fresh {
            assert_eq!(task.await.unwrap().unwrap(), 2);
        }
        assert_eq!(
            runs.load(Ordering::SeqCst),
            2,
            "the five fresh reads shared one run"
        );
    }

    #[tokio::test]
    async fn errors_reach_every_waiter_and_are_not_kept() {
        let reads = Arc::new(Reads::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let key = ReadKey::Shallow(Uuid::new_v4());
        let failing = |runs: &Arc<AtomicUsize>| {
            let runs = Arc::clone(runs);
            move || async move {
                runs.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(30)).await;
                Err::<u32, _>(ApiError::conflict("git_lock", "locked"))
            }
        };
        let tasks: Vec<_> = (0..3)
            .map(|_| {
                let reads = Arc::clone(&reads);
                let compute = failing(&runs);
                let key = key.clone();
                tokio::spawn(async move {
                    reads
                        .read(key, Freshness::Recent(Duration::from_secs(1)), one, compute)
                        .await
                        .err()
                        .map(|error| error.code())
                })
            })
            .collect();
        for task in tasks {
            assert_eq!(task.await.unwrap(), Some("git_lock"));
        }
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        let again = reads
            .read(
                key,
                Freshness::Recent(Duration::from_secs(1)),
                one,
                counted(&runs, Duration::ZERO, 3),
            )
            .await
            .unwrap();
        assert_eq!(*again.value, 3, "a failure is not served from the cache");
    }

    #[tokio::test]
    async fn a_cancelled_client_does_not_cancel_the_shared_read() {
        let reads = Arc::new(Reads::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let key = ReadKey::Status(Uuid::new_v4());
        let leaving = {
            let reads = Arc::clone(&reads);
            let compute = counted(&runs, Duration::from_millis(80), 5);
            let key = key.clone();
            tokio::spawn(async move {
                let _ = reads
                    .read(key, Freshness::Recent(Duration::from_secs(1)), one, compute)
                    .await;
            })
        };
        tokio::time::sleep(Duration::from_millis(10)).await;
        let staying = {
            let reads = Arc::clone(&reads);
            let compute = counted(&runs, Duration::from_millis(80), 6);
            let key = key.clone();
            tokio::spawn(async move {
                reads
                    .read(key, Freshness::Recent(Duration::from_secs(1)), one, compute)
                    .await
                    .map(|shared| *shared.value)
            })
        };
        tokio::time::sleep(Duration::from_millis(10)).await;
        leaving.abort();
        assert_eq!(staying.await.unwrap().unwrap(), 5);
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert_eq!(reads.stats().shared, 1);
    }

    #[tokio::test]
    async fn invalidation_stops_serving_the_old_result() {
        let reads = Reads::default();
        let runs = Arc::new(AtomicUsize::new(0));
        let worktree = Uuid::new_v4();
        let key = ReadKey::Status(worktree);
        let recent = Freshness::Recent(Duration::from_secs(60));
        let first = reads
            .read(key.clone(), recent, one, counted(&runs, Duration::ZERO, 1))
            .await
            .unwrap();
        let cached = reads
            .read(key.clone(), recent, one, counted(&runs, Duration::ZERO, 2))
            .await
            .unwrap();
        assert_eq!((*first.value, *cached.value), (1, 1));
        assert_eq!(reads.stats().cached, 1);
        reads.invalidate_worktree(worktree);
        let after = reads
            .read(key, recent, one, counted(&runs, Duration::ZERO, 3))
            .await
            .unwrap();
        assert_eq!(*after.value, 3);
        assert_eq!(reads.stats().computed, 2);
    }

    #[tokio::test]
    async fn the_cache_stays_within_its_weight() {
        let reads = Reads::default();
        let runs = Arc::new(AtomicUsize::new(0));
        fn heavy(_: &u32) -> usize {
            MAX_WEIGHT / 4
        }
        for _ in 0..12 {
            reads
                .read(
                    ReadKey::Status(Uuid::new_v4()),
                    Freshness::Recent(Duration::from_secs(60)),
                    heavy,
                    counted(&runs, Duration::ZERO, 0),
                )
                .await
                .unwrap();
        }
        let stats = reads.stats();
        assert!(stats.weight_bytes <= MAX_WEIGHT, "{stats:?}");
        assert!(stats.evicted >= 8, "{stats:?}");
    }

    fn diff(worktree: Uuid, path: usize) -> ReadKey {
        ReadKey::Diff {
            worktree,
            staged: false,
            paths: vec![format!("file-{path}")],
        }
    }

    fn start(
        reads: &Arc<Reads>,
        runs: &Arc<AtomicUsize>,
        key: ReadKey,
    ) -> tokio::task::JoinHandle<Result<u32, ApiError>> {
        let reads = Arc::clone(reads);
        let compute = counted(runs, Duration::from_secs(30), 1);
        tokio::spawn(async move {
            reads
                .read(key, Freshness::Recent(Duration::from_secs(1)), one, compute)
                .await
                .map(|shared| *shared.value)
        })
    }

    #[tokio::test]
    async fn f02_distinct_pending_reads_are_bounded_per_place_and_in_all() {
        let reads = Arc::new(Reads::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let tree = Uuid::new_v4();
        let mut waiting: Vec<_> = (0..MAX_PENDING_PER_PLACE)
            .map(|path| start(&reads, &runs, diff(tree, path)))
            .collect();
        tokio::time::sleep(Duration::from_millis(20)).await;
        let refused = start(&reads, &runs, diff(tree, MAX_PENDING_PER_PLACE))
            .await
            .unwrap()
            .expect_err("a seventeenth different read of one working tree waits for none");
        assert_eq!(refused.code(), "git_reads_busy");
        let response = axum::response::IntoResponse::into_response(refused);
        assert_eq!(response.status(), axum::http::StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(response.headers()["retry-after"], "1");
        waiting.push(start(&reads, &runs, diff(tree, 0)));
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(
            reads.stats().shared,
            1,
            "joining a pending read is still allowed"
        );

        for index in MAX_PENDING_PER_PLACE..MAX_PENDING {
            waiting.push(start(&reads, &runs, ReadKey::Status(Uuid::new_v4())));
            if index % 8 == 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        let stats = reads.stats();
        assert_eq!(stats.pending, MAX_PENDING);
        let refused = start(&reads, &runs, ReadKey::Status(Uuid::new_v4()))
            .await
            .unwrap()
            .expect_err("no more than 64 different reads wait in all");
        assert_eq!(refused.code(), "git_reads_busy");
        assert_eq!(reads.stats().refused, 2);
        assert_eq!(runs.load(Ordering::SeqCst), MAX_PENDING);

        for task in &waiting {
            task.abort();
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        let stats = reads.stats();
        assert_eq!(
            stats.pending, 0,
            "reads nobody waits for any more are dropped"
        );
        assert_eq!(stats.cancelled, MAX_PENDING as u64);
    }

    #[tokio::test]
    async fn f02_a_read_every_client_left_stops_and_frees_its_place() {
        struct Dropped(Arc<AtomicUsize>);
        impl Drop for Dropped {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
        let reads = Arc::new(Reads::default());
        let dropped = Arc::new(AtomicUsize::new(0));
        let key = ReadKey::Status(Uuid::new_v4());
        let clients: Vec<_> = (0..3)
            .map(|_| {
                let reads = Arc::clone(&reads);
                let key = key.clone();
                let guard = Dropped(Arc::clone(&dropped));
                tokio::spawn(async move {
                    reads
                        .read(
                            key,
                            Freshness::Recent(Duration::from_secs(1)),
                            one,
                            move || {
                                Box::pin(async move {
                                    let _guard = guard;
                                    std::future::pending::<Result<u32, ApiError>>().await
                                })
                            },
                        )
                        .await
                        .map(|shared| *shared.value)
                })
            })
            .collect();
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(reads.stats().pending, 1);
        clients[0].abort();
        clients[1].abort();
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(reads.stats().pending, 1, "one client still waits");
        clients[2].abort();
        tokio::time::sleep(Duration::from_millis(50)).await;
        let stats = reads.stats();
        assert_eq!((stats.pending, stats.cancelled), (0, 1));
        assert!(
            dropped.load(Ordering::SeqCst) >= 1,
            "the computation was dropped"
        );

        let runs = Arc::new(AtomicUsize::new(0));
        let again = reads
            .read(
                key,
                Freshness::Recent(Duration::from_secs(1)),
                one,
                counted(&runs, Duration::from_millis(1), 9),
            )
            .await
            .expect("the same read runs again later");
        assert_eq!(*again.value, 9);
    }
}
