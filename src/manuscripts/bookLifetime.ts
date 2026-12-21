// The desktop shutdown bridge must wait for every open tab, including hidden ones.
const writers = new Set<() => Promise<void>>();

export function registerBookWriter(writer: () => Promise<void>) {
    writers.add(writer);
    return () => { writers.delete(writer); };
}

export function flushBookWriters() {
    return Promise.all(Array.from(writers, writer => writer()));
}
