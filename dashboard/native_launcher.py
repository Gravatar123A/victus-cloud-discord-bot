import json
import os
import sys
import webbrowser
from pathlib import Path
import webview


def resource_path(relative: str) -> Path:
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    return base / relative


def get_config_file() -> Path:
    appdata = os.environ.get("APPDATA") or str(Path.home())
    return Path(appdata) / "VictusBotDashboard" / "victus-dashboard-config.json"


def parse_env(env_path: Path) -> dict[str, str]:
    if not env_path.is_file():
        return {}
    out: dict[str, str] = {}
    try:
        for line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            trimmed = line.strip()
            if not trimmed or trimmed.startswith("#") or "=" not in trimmed:
                continue
            k, v = trimmed.split("=", 1)
            k = k.strip()
            v = v.strip()
            if (v.startswith('"') and v.endswith('"')) or (v.startswith("'") and v.endswith("'")):
                v = v[1:-1]
            out[k] = v
    except Exception:
        pass
    return out


class DesktopBridge:
    def __init__(self) -> None:
        self.window = None
        self.maximized = False

    def minimize(self) -> None:
        if self.window:
            self.window.minimize()

    def maximize(self) -> bool:
        if not self.window:
            return False
        if self.maximized:
            self.window.restore()
            self.maximized = False
        else:
            self.window.maximize()
            self.maximized = True
        return self.maximized

    def close(self) -> None:
        if self.window:
            self.window.destroy()

    def get_config(self) -> dict:
        cfg_file = get_config_file()
        try:
            if cfg_file.is_file():
                return json.loads(cfg_file.read_text(encoding="utf-8"))
        except Exception:
            pass
        return {"url": "http://127.0.0.1:3847", "token": ""}

    def save_config(self, cfg: dict) -> bool:
        cfg_file = get_config_file()
        cfg_file.parent.mkdir(parents=True, exist_ok=True)
        cfg_file.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
        return True

    def auto_detect_bot(self) -> dict:
        exe_dir = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
        candidates = [
            Path.cwd(),
            Path.cwd().parent,
            exe_dir,
            exe_dir.parent,
            exe_dir.parent.parent,
            Path(r"C:\Users\arhan\Documents\Victusd\Dc Bot"),
            Path(r"C:\Users\arhan\Documents\kyotrix"),
        ]
        seen = set()
        bots = []
        seen_urls = set()
        for folder in candidates:
            try:
                folder = folder.resolve()
            except Exception:
                continue
            if folder in seen:
                continue
            seen.add(folder)

            env_map = parse_env(folder / ".env") or parse_env(folder / "env")
            token = env_map.get("DASHBOARD_API_TOKEN", "").strip()
            token_file = folder / "data" / "dashboard-token.json"
            if not token and token_file.is_file():
                try:
                    token = json.loads(token_file.read_text(encoding="utf-8")).get("token", "").strip()
                except Exception:
                    pass

            if token:
                host = env_map.get("DASHBOARD_HOST", "127.0.0.1")
                if not host or host == "0.0.0.0":
                    host = "127.0.0.1"
                is_kyotrix = "kyotrix" in str(folder).lower() or token.startswith("vct_kyo_")
                default_port = "25636" if is_kyotrix else "3847"
                port = env_map.get("DASHBOARD_PORT") or (env_map.get("PORT") if is_kyotrix else "") or default_port
                url = f"http://{host}:{port}"
                if url in seen_urls:
                    continue
                seen_urls.add(url)
                bots.append({
                    "found": True,
                    "name": "Kyotrix Bot" if is_kyotrix else "Victus Cloud Bot",
                    "botType": "kyotrix" if is_kyotrix else "victus",
                    "url": url,
                    "token": token,
                    "sourceDir": str(folder),
                })

        if bots:
            return {"found": True, "bots": bots, **bots[0]}
        return {"found": False, "bots": []}

    def open_external(self, url: str) -> None:
        webbrowser.open(url)


# Expose the exact same window.victusDesktop API used by renderer/app.js
BRIDGE_SHIM_JS = """
(function() {
  if (window.victusDesktop) return;
  function ready() {
    if (!window.pywebview || !window.pywebview.api) return false;
    window.victusDesktop = {
      minimize: () => window.pywebview.api.minimize(),
      maximize: () => window.pywebview.api.maximize(),
      close: () => window.pywebview.api.close(),
      getConfig: () => window.pywebview.api.get_config(),
      saveConfig: (cfg) => window.pywebview.api.save_config(cfg),
      autoDetectBot: () => window.pywebview.api.auto_detect_bot(),
      openExternal: (url) => window.pywebview.api.open_external(url),
    };
    return true;
  }
  if (!ready()) {
    window.addEventListener('pywebviewready', ready);
  }
})();
"""


def main() -> None:
    api = DesktopBridge()
    index_html = resource_path("renderer/index.html")
    win = webview.create_window(
        title="Victus Cloud — Bot Command Center",
        url=index_html.as_uri(),
        js_api=api,
        width=1440,
        height=900,
        min_size=(1120, 720),
        frameless=True,
        easy_drag=False,
        background_color="#FFFFFF",
    )
    api.window = win

    def on_loaded():
        win.evaluate_js(BRIDGE_SHIM_JS)

    win.events.loaded += on_loaded
    webview.start(debug=False)


if __name__ == "__main__":
    main()
