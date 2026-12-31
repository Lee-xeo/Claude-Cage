import React from "react";
import { createRoot } from "react-dom/client";
import { AccountProvider } from "../src/account";
import { AppearanceProvider } from "../src/appearance";
import { TerminalView } from "../src/views";
import "../src/style.css";

const root = createRoot(document.getElementById("terminal"));
window.showTestTerminal = (visible = true) =>
  root.render(
    <AccountProvider>
      <AppearanceProvider>
        <TerminalView
          session={{ id: "image-test" }}
          visible={visible}
          onStatus={(text) => {
            document.getElementById("status").textContent = text;
          }}
        />
      </AppearanceProvider>
    </AccountProvider>,
  );
window.showTestTerminal();
