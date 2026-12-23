import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { reloadWhenDeploying } from "./deploying.ts";
import { currentPreview } from "./preview.ts";
import "./styles.css";

// Only previews switch versions under an open page (see .github/workflows/preview.yml).
if (currentPreview) {
  window.fetch = reloadWhenDeploying(window.fetch.bind(window), () => window.location.reload());
}

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from index.html");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
