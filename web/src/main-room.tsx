import { createRoot } from "react-dom/client";
import { BASE } from "./api";
import { Home, Join } from "./Entry";
import { Room } from "./Room";
import { AppShell, ToastProvider } from "@nuage/ui";
import "@nuage/ui/styles.css";
import "./style.css";

const [page, key] = location.pathname.slice(BASE.length + 1).split("/");
createRoot(document.getElementById("root")!).render(
  <AppShell><ToastProvider>
    {page === "r" ? <Room id={key} /> : page === "join" ? <Join ticket={location.hash.slice(1)} /> : <Home />}
  </ToastProvider></AppShell>,
);
