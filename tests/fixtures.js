import { vi } from "vitest";

export const customer = {
  userId: "11111111-1111-4111-8111-111111111111",
  role: "CUSTOMER",
  status: "ACTIVE",
};
export const manager = {
  userId: "22222222-2222-4222-8222-222222222222",
  role: "MANAGER",
  status: "ACTIVE",
};
export const admin = {
  userId: "33333333-3333-4333-8333-333333333333",
  role: "ADMIN",
  status: "ACTIVE",
};

export const access = (accessToken = "candidate-one") => ({
  accessToken,
  tokenType: "Bearer",
  expiresAt: new Date(Date.now() + 300_000).toISOString(),
});

export function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function memoryTabs() {
  let marker = { id: "initial", readable: true, blocked: false };
  let lock = Promise.resolve();
  let counter = 0;
  const listeners = new Set();
  return {
    read: () => marker,
    write(blocked) {
      marker = { id: String(++counter), readable: true, blocked };
      return marker;
    },
    invalidate(blocked) {
      const next = this.write(blocked);
      listeners.forEach((listener) => listener(next));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    lock: vi.fn((task) => {
      const pending = lock.then(task);
      lock = pending.catch(() => {});
      return pending;
    }),
  };
}
