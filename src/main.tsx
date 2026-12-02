import { render } from "preact";
import { App } from "./App.tsx";
import { loadBooks } from "./state.ts";

render(<App />, document.getElementById("app")!);
void loadBooks();

let connected = false;
const events = new EventSource("/_api/events");
events.onmessage = () => void loadBooks();
events.onopen = () => {
  if (connected) void loadBooks();
  connected = true;
};
