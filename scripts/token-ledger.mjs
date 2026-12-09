// The tokens an endurance run makes to throw away, until each deletion is answered. A daemon
// restart can cut any step: the creation (the token may exist without the run ever learning its
// id, so it is known by its name, each name being unique), a step after it, or the deletion
// itself. Once the run is over, `settle` deletes what is left and reports it, and reports as a
// failure a token whose deletion was answered but that the daemon still lists.

export class TokenLedger {
  constructor() {
    this.unanswered = new Set(); // names whose creation got no answer yet
    this.undeleted = new Map(); // id -> name, created and not yet deleted
    this.deleted = new Map(); // id -> name, deletion answered
  }

  creating(name) {
    this.unanswered.add(name);
  }

  created(name, id) {
    this.unanswered.delete(name);
    this.undeleted.set(id, name);
  }

  // A deletion answered 204, or 404 for a token already gone.
  gone(id, name = this.undeleted.get(id)) {
    this.undeleted.delete(id);
    this.deleted.set(id, name);
  }

  pending() {
    return { unanswered: [...this.unanswered], undeleted: [...this.undeleted.keys()] };
  }

  // `listed` is the daemon's token list; `remove(id)` deletes one and returns the HTTP status.
  async settle(listed, remove) {
    const deletedAfterTheRun = [];
    const cameBack = [];
    const failed = [];
    for (const token of listed) {
      if (this.deleted.has(token.id)) {
        cameBack.push(describe(token));
        continue;
      }
      const byId = this.undeleted.has(token.id);
      if (!byId && !this.unanswered.has(token.name)) continue;
      const status = await remove(token.id);
      if (status === 204 || status === 404) {
        this.unanswered.delete(token.name);
        this.gone(token.id, token.name);
        deletedAfterTheRun.push({ ...describe(token), how: byId ? "by id" : "by name" });
      } else {
        failed.push({ ...describe(token), status });
      }
    }
    // Ids recorded as created that the daemon no longer lists: the deletion was done, its answer lost.
    const listedIds = new Set(listed.map((token) => token.id));
    for (const id of [...this.undeleted.keys()]) if (!listedIds.has(id)) this.gone(id);
    // Names never answered and not listed: the creation never reached the database.
    const neverCreated = [...this.unanswered].filter((name) => !listed.some((token) => token.name === name));
    for (const name of neverCreated) this.unanswered.delete(name);
    return { deletedAfterTheRun, cameBack, failed, neverCreated };
  }
}

function describe(token) {
  const { id, name, state, created_at, revoked_at } = token;
  return { id, name, state, created_at, revoked_at };
}
