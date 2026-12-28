/** Cleans up after itself, because one signal can last as long as the server. */
export async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export async function wait(ms: number, signal: AbortSignal): Promise<void> {
  await within(new Promise<never>(() => {}), ms, signal);
}

/** Gives up on `work` after `ms`, returning null. */
export async function within<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T | null> {
  signal.throwIfAborted();
  if (ms <= 0) return null;
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeUp = new Promise<null>((done) => (timer = setTimeout(() => done(null), ms)));
    return await unlessAborted(Promise.race([work, timeUp]), signal);
  } finally {
    clearTimeout(timer);
  }
}
