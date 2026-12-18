import "./style.css";
import { Api } from "./api.ts";
import { errorText, setLocale, getLocale } from "./i18n.ts";
import { renderAuth, renderCharacters, type Nav } from "./ui/screens.ts";
import { startOnline, startSandbox } from "./game/session.ts";

const ui = document.getElementById("ui")!;
const canvas = document.getElementById("game") as HTMLCanvasElement;
canvas.style.display = "none";
setLocale(getLocale());

const api = new Api();
const params = new URLSearchParams(location.search);
const resetToken = params.get("reset") ?? "";

const nav: Nav = {
  toAuth: (mode = "login", notice = "") => renderAuth(ui, api, nav, mode, notice, resetToken),
  toCharacters: () => void renderCharacters(ui, api, nav),
  toGame: (character) => void startOnline(canvas, ui, api, character, () => nav.toCharacters()),
  toSandbox: () =>
    void startSandbox(canvas, ui, () => (api.hasSession() ? nav.toCharacters() : nav.toAuth())),
};
api.onLoggedOut = (reason) => nav.toAuth("login", errorText(reason));

if (params.has("sandbox")) nav.toSandbox();
else if (resetToken) nav.toAuth("reset");
else if (api.hasSession()) nav.toCharacters();
else nav.toAuth("login");
