// The comparison off the page's own thread: a large file never stops the window.
import { Engine } from "./csvReconcile";

const scope = self as unknown as {
  onmessage: (e: MessageEvent<{ id: number; method: string; args: unknown[] }>) => void;
  postMessage: (message: unknown) => void;
};
const engine = new Engine();
scope.onmessage = ({ data: { id, method, args } }) => {
  try {
    const value = method === "ready" ? true : (engine as any)[method](...args);
    scope.postMessage({ id, value });
  } catch (e) {
    scope.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
