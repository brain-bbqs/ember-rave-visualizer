import { hasRaveCompatibleHeader } from "../lib/electrodeTable";

interface HeaderWorkerScope {
  addEventListener: (type: "message", listener: (event: MessageEvent<unknown>) => void) => void;
  postMessage: (compatible: boolean) => void;
}

const scope = self as unknown as HeaderWorkerScope;

scope.addEventListener("message", (event) => {
  scope.postMessage(typeof event.data === "string" && hasRaveCompatibleHeader(event.data));
});
