import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { followPreferences } from "./state/preferences";
import "./styles.css";
import "./app.css";

async function start() {
  // Lets the UI be opened in a normal browser during development. The condition is constant in a
  // production build, so the sample backend is left out of it.
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const { installMockBackend } = await import("./lib/mockBackend");
    installMockBackend();
  }
  followPreferences();
  const root = document.getElementById("root");
  if (!root) throw new Error("index.html has no #root element");
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start();
