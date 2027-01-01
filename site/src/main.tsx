import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { Theme } from "@astryxdesign/core/theme";
import { App } from "./App";
import { noctisTheme } from "./theme";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Theme theme={noctisTheme} mode="dark">
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </Theme>
  </StrictMode>,
);
