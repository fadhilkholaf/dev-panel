# DevPanel

Desktop app to start, stop and watch local development projects, to check and restart services on your servers, and to watch your sites. Windows first.

| | |
|---|---|
| Install dependencies | `bun install` |
| Run in development | `bun run app` |
| Build the program and its installer | `bun run app:build` (output: `src-tauri/target/release/` and `bundle/nsis/` in it) |
| All tests | `bun run test` |
| UI only, with sample data | `bun run dev`, then open http://127.0.0.1:1420 (add `?scene=empty`, `?scene=error` or `?scene=ports-error`) |

Needs Bun, Rust (MSVC), the Microsoft C++ Build Tools and WebView2. Bun is only used for development; it is not part of the app.

## Renaming

Change `productName` and `mainBinaryName` in `src-tauri/tauri.conf.json`. The window title, UI and executable follow.

`identifier` in the same file decides the settings folder. If you change it, move your settings file too.

## Your data

`%APPDATA%\com.devpanel.desktop\settings.json` holds projects, commands, servers, sites and preferences, including environment variables, as plain text. `window.json` next to it holds the window size and position. Keep secrets in each project's own `.env` file. This app only checks whether one exists; it never reads it.

## Servers

The app runs the system's own `ssh` with your SSH config, keys and agent. It never asks for a password or passphrase, so load a protected key with `ssh-add` first.

- Host keys are always checked, on jump hosts too. An unknown or changed key stops the connection. Connect once in a terminal to accept a new key yourself.
- `ssh_config` in the settings folder holds the strict settings and then includes your own config. The app rewrites it.
- If your config reaches a server through a `ProxyCommand` of your own, that command follows its own rules.
- Everything the app can run on a server is in `src-tauri/src/servers/remote.rs`: `systemctl show`, `systemctl restart` (then with `sudo -n` if needed) and `journalctl`, only for services you added.

## Site checks

Each site is requested at its interval while the app runs, also in the tray. It is up if the final answer, after at most 5 redirects, comes in time and is not an HTTP error (400 and above). Certificates are checked against the Windows certificate store. A proxy that you entered in the Windows settings is used, except for sites on this computer; setup scripts and automatic detection are not supported.

- After a failure, a second check follows: after 5 seconds, or after 30 if a site on the internet did not answer at all, because that may be your own connection. Only if that fails too is the site down.
- You are notified when a site that was up goes down, and when one that was down recovers. Not if it was already down when the app started, and not while this computer itself is offline.
- Notifications carry the app's own name only if it was installed. Otherwise Windows shows them as coming from PowerShell.

## Installer

Download it from the [latest release](https://github.com/fadhilkholaf/dev-panel/releases/latest). It installs for the current user, without administrator rights. It is not signed, so Windows SmartScreen may warn about it on other computers. Updating or removing the app closes it, and that ends the commands it is running. The uninstaller keeps your settings unless you tick the box to delete them.

## Releasing

1. Set the new version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`, and run `cargo check` in `src-tauri` so that `Cargo.lock` follows.
2. Describe the changes in `CHANGELOG.md` under `## <version>`.
3. Commit and push, then push a tag: `git tag v0.2.0` and `git push origin v0.2.0`.

GitHub then runs the tests, builds the installer and publishes the release. Do not upload an installer that you built yourself: it contains folder names from your computer.

## How it fits together

- `scripts/`: the text of a release, and the third-party notices.
- `src/lib/ipc.ts`: every call the UI can make. Each one is a function in `src-tauri/src/commands.rs`, listed in `build.rs` and allowed in `capabilities/main.json`.
- `src-tauri/src/process/`: starting, watching and stopping commands, and their logs. Independent of Tauri.
- `src-tauri/src/ports.rs`: who listens on which port, and the checks before ending a process.
- `src-tauri/src/servers/`: services on servers over SSH. Host and service names have their own types, which can only be made by checking them.
- `src-tauri/src/sites/`: checking the sites. `notify.rs` turns what it finds into notifications.
- `src-tauri/src/window.rs`, `tray.rs`: closing, hiding, quitting and the tray icon.
- `src-tauri/src/platform/`: everything specific to an operating system, behind the three traits in `mod.rs`. Linux needs one new file there.

## License

MIT. See [LICENSE](LICENSE). The libraries in the app have their own licenses, listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). Every build updates that file, and the installer puts both next to the program. If a library has no license text, the build fails until you add it to `scripts/notices.ts`.
