/**
 * One ordered cleanup stack for the whole process.
 *
 * `boot()` tears down with `docker compose down -v`, which destroys the database
 * and every replication slot in it. A slot's own SIGINT handler registered beside
 * that teardown would race it, and a slot "dropped" by a destroyed database
 * proves nothing about the handler (E4 §07). So cleanups run last-registered
 * first: a slot opened after its database closes before it, while the database
 * still exists to be asked.
 *
 * A second signal during cleanup is ignored. Exiting half-way through a drop is
 * how a slot gets left behind.
 */

type Cleanup = () => Promise<void>;

interface Entry {
  readonly id: number;
  readonly label: string;
  readonly run: Cleanup;
}

const stack: Entry[] = [];
let nextId = 1;
let installed = false;
let running: Promise<readonly string[]> | null = null;

export interface CleanupFailure {
  readonly label: string;
  readonly message: string;
}

/** Registers a cleanup. The returned function unregisters it once it is no longer owed. */
export function onInterrupt(label: string, run: Cleanup): () => void {
  installHandlers();
  const id = nextId;
  nextId += 1;
  stack.push({ id, label, run });
  return (): void => {
    const index = stack.findIndex((entry) => entry.id === id);
    if (index >= 0) {
      stack.splice(index, 1);
    }
  };
}

/** Runs every registered cleanup, newest first, each exactly once. Returns the labels that failed. */
export function runCleanups(): Promise<readonly string[]> {
  if (running !== null) {
    return running;
  }
  running = (async (): Promise<readonly string[]> => {
    const failed: string[] = [];
    for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
      try {
        await entry.run();
      } catch {
        failed.push(entry.label);
      }
    }
    return failed;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Labels still owed, newest first. */
export function pendingCleanups(): readonly string[] {
  return stack.map((entry) => entry.label).reverse();
}

function exitAfterCleanups(code: number): void {
  if (running !== null) {
    return;
  }
  void runCleanups().finally(() => process.exit(code));
}

function installHandlers(): void {
  if (installed) {
    return;
  }
  installed = true;
  process.on("SIGINT", () => exitAfterCleanups(130));
  process.on("SIGTERM", () => exitAfterCleanups(143));
}

/**
 * A wall-clock bound on the whole run. On expiry the cleanups run and the
 * process exits 124, the code `timeout(1)` uses. Returns the disarm function.
 */
export function armDeadline(ms: number): () => void {
  installHandlers();
  const timer = setTimeout(() => exitAfterCleanups(124), ms);
  timer.unref();
  return (): void => clearTimeout(timer);
}
