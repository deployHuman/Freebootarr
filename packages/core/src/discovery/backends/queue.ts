/**
 * A small async queue, so a backend can push observations as they arrive and the
 * caller can `for await` over them. The failure path is part of the contract: a
 * backend that dies mid-scan must end the iteration with an error, not with a
 * silent "no more ports".
 */

import type { PortObservation } from "./types.js";

export class ObservationQueue implements AsyncIterable<PortObservation> {
  private readonly values: PortObservation[] = [];
  private readonly waiters: Array<(result: IteratorResult<PortObservation>) => void> = [];
  private closed = false;
  private failure: Error | null = null;

  push(value: PortObservation): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter === undefined) {
      this.values.push(value);
      return;
    }
    waiter({ value, done: false });
  }

  fail(error: unknown): void {
    if (this.failure === null) {
      this.failure =
        error instanceof Error
          ? error
          : new Error(typeof error === "string" ? error : "port scan backend failed");
    }
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<PortObservation> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.failure !== null) return Promise.reject(this.failure);
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}
