import { setTimeout as delay } from "node:timers/promises";

/** Apply in input order, waiting for each mutation before starting the next. */
export async function mapSerial<T, R>(items: readonly T[], fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const result: R[] = [];
  async function advance(index: number): Promise<void> {
    if (index === items.length) return;
    result.push(await fn(items[index]!, index));
    await advance(index + 1);
  }
  await advance(0);
  return result;
}

/** Poll until the first observation, never overlapping read attempts. */
export async function pollUntil<T>(read: () => Promise<T | null>, attempts: number, intervalMs: number): Promise<T | null> {
  if (attempts === 0) return null;
  const result = await read();
  if (result !== null || attempts === 1) return result;
  await delay(intervalMs);
  return pollUntil(read, attempts - 1, intervalMs);
}
