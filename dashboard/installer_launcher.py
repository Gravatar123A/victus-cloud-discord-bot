import os
import shutil
import subprocess
import sys
from pathlib import Path
import tkinter as tk
from tkinter import messagebox


def resource_path(relative: str) -> Path:
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    return base / relative


def create_shortcut(target_exe: Path, shortcut_path: Path, icon_path: Path, work_dir: Path) -> None:
    shortcut_path.parent.mkdir(parents=True, exist_ok=True)
    ps_script = (
        '$ws = New-Object -ComObject WScript.Shell; '
        f'$sc = $ws.CreateShortcut("{shortcut_path}"); '
        f'$sc.TargetPath = "{target_exe}"; '
        f'$sc.WorkingDirectory = "{work_dir}"; '
        f'$sc.IconLocation = "{icon_path}"; '
        '$sc.Description = "Victus Cloud Bot Command Center"; '
        '$sc.Save()'
    )
    subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def main() -> None:
    install_dir = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Programs" / "VictusBotDashboard"
    target_exe = install_dir / "VictusBotDashboard.exe"
    target_icon = install_dir / "icon.ico"

    root = tk.Tk()
    root.title("Victus Cloud — Dashboard Installer")
    root.geometry("460x260")
    root.resizable(False, False)
    root.configure(bg="#FFFFFF")

    tk.Label(
        root,
        text="Victus Cloud",
        fg="#5B2ACB",
        bg="#FFFFFF",
        font=("Segoe UI", 10, "bold"),
    ).pack(anchor="w", padx=26, pady=(24, 2))

    tk.Label(
        root,
        text="Install Bot Command Center",
        fg="#17131F",
        bg="#FFFFFF",
        font=("Segoe UI", 16, "bold"),
    ).pack(anchor="w", padx=26)

    status_var = tk.StringVar(
        value=f"Install location:\n{install_dir}\n\nCreates Desktop and Start Menu shortcuts."
    )
    tk.Label(
        root,
        textvariable=status_var,
        fg="#68616F",
        bg="#FFFFFF",
        justify="left",
        font=("Segoe UI", 9),
    ).pack(anchor="w", padx=26, pady=(12, 18))

    btn_frame = tk.Frame(root, bg="#FFFFFF")
    btn_frame.pack(fill="x", padx=26, pady=(0, 20))

    def do_install() -> None:
        install_btn.config(state="disabled", text="Installing...")
        root.update()
        try:
            src_exe = resource_path("VictusBotDashboard.exe")
            src_ico = resource_path("assets/icon.ico")
            if not src_exe.is_file():
                raise FileNotFoundError(f"Bundled app missing: {src_exe}")

            install_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_exe, target_exe)
            if src_ico.is_file():
                shutil.copy2(src_ico, target_icon)

            desktop_lnk = Path.home() / "Desktop" / "Victus Bot Dashboard.lnk"
            start_menu_lnk = (
                Path(os.environ.get("APPDATA", str(Path.home())))
                / "Microsoft"
                / "Windows"
                / "Start Menu"
                / "Programs"
                / "Victus Bot Dashboard.lnk"
            )
            icon_use = target_icon if target_icon.is_file() else target_exe
            create_shortcut(target_exe, desktop_lnk, icon_use, install_dir)
            create_shortcut(target_exe, start_menu_lnk, icon_use, install_dir)

            status_var.set("Installation complete! Launching Victus Bot Dashboard...")
            root.update()
            subprocess.Popen([str(target_exe)], cwd=str(install_dir))
            root.after(900, root.destroy)
        except Exception as exc:
            messagebox.showerror("Installation Failed", str(exc))
            install_btn.config(state="normal", text="Install & Launch")

    install_btn = tk.Button(
        btn_frame,
        text="Install & Launch",
        command=do_install,
        bg="#5B2ACB",
        fg="#FFFFFF",
        activebackground="#4B20AE",
        activeforeground="#FFFFFF",
        relief="flat",
        font=("Segoe UI", 10, "bold"),
        padx=18,
        pady=9,
        cursor="hand2",
    )
    install_btn.pack(side="left")

    tk.Button(
        btn_frame,
        text="Cancel",
        command=root.destroy,
        bg="#F5F1FF",
        fg="#17131F",
        activebackground="#E8E1F2",
        activeforeground="#17131F",
        relief="flat",
        font=("Segoe UI", 10),
        padx=14,
        pady=9,
        cursor="hand2",
    ).pack(side="left", padx=(10, 0))

    root.mainloop()


if __name__ == "__main__":
    main()
