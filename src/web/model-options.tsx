import { useStore } from './store.ts';

/** Keeps the saved model visible even when it is no longer offered. */
export function ModelOptions({ current }: { current: string }) {
  const { models } = useStore();
  const known = models.some((model) => model.id === current);
  return (
    <>
      {!known && <option value={current}>{models.length ? `${current} (unavailable)` : current}</option>}
      {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
    </>
  );
}
