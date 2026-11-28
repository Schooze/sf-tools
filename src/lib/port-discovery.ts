// Rescan without opening ports. Wait for each scan before scheduling the next one.
export function startPortDiscovery(
  scan: () => Promise<void>,
  shouldScan: () => boolean,
  delay = 1500,
  timers = {
    setTimeout: (callback: () => void, ms: number) => globalThis.setTimeout(callback, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
  },
) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    try {
      if (!stopped && shouldScan()) await scan();
    } finally {
      if (!stopped) timer = timers.setTimeout(tick, delay);
    }
  };
  void tick();
  return () => {
    stopped = true;
    if (timer !== undefined) timers.clearTimeout(timer);
  };
}
