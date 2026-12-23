//! Desktop notifications about sites.

use std::time::Duration;

use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;

use crate::sites::Change;
use crate::{platform, window};

/// Sites on one server go down together. One notification is enough for them.
const COLLECT: Duration = Duration::from_secs(2);
const MAX_NAMES: usize = 5;

/// Shows whatever is sent to it.
pub fn start(app: &AppHandle) -> mpsc::UnboundedSender<Change> {
    let (send, mut changes) = mpsc::unbounded_channel();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(first) = changes.recv().await {
            tokio::time::sleep(COLLECT).await;
            let mut all = vec![first];
            while let Ok(change) = changes.try_recv() {
                all.push(change);
            }
            for (title, body) in compose(all) {
                let notification = platform::Notification {
                    app_id: app.config().identifier.clone(),
                    app_name: window::app_name(&app),
                    title,
                    body,
                };
                let clicked = app.clone();
                let on_click = move || {
                    window::show(&clicked);
                    let _ = clicked.emit_to(window::MAIN, "open-sites", ());
                };
                // Talks to a Windows service, which can take a moment.
                let shown = tauri::async_runtime::spawn_blocking(move || {
                    platform::notify(&notification, Box::new(on_click))
                });
                if let Ok(Err(e)) = shown.await {
                    eprintln!("could not show a notification: {e}");
                }
            }
        }
    });
    send
}

/// Title and text: at most one about sites that are down and one about sites
/// that are up again.
fn compose(changes: Vec<Change>) -> Vec<(String, String)> {
    let mut latest: Vec<Change> = Vec::new();
    for change in changes {
        latest.retain(|other| other.site_id != change.site_id);
        latest.push(change);
    }
    let (up, down): (Vec<_>, Vec<_>) = latest.into_iter().partition(|change| change.up);
    [(down, "down"), (up, "up again")]
        .into_iter()
        .filter_map(|(sites, what)| match sites.as_slice() {
            [] => None,
            [one] => {
                let body = one.problem.clone().unwrap_or_else(|| "It answers normally.".into());
                Some((format!("{} is {what}", one.name), body))
            }
            many => {
                let mut names: Vec<_> = many.iter().take(MAX_NAMES).map(|site| site.name.clone()).collect();
                if many.len() > MAX_NAMES {
                    names.push(format!("{} more", many.len() - MAX_NAMES));
                }
                Some((format!("{} sites are {what}", many.len()), names.join(", ")))
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(name: &str, up: bool) -> Change {
        let problem = (!up).then(|| "Refused.".to_owned());
        Change { site_id: name.into(), name: name.into(), up, problem }
    }

    #[test]
    fn one_site_is_named_with_the_reason() {
        assert_eq!(compose(vec![change("Shop", false)]), [("Shop is down".into(), "Refused.".into())]);
        assert_eq!(compose(vec![change("Shop", true)]), [("Shop is up again".into(), "It answers normally.".into())]);
    }

    #[test]
    fn several_sites_share_a_notification() {
        let down = (0..7).map(|n| change(&format!("s{n}"), false));
        let all = down.chain([change("a", true), change("b", true)]).collect();
        assert_eq!(
            compose(all),
            [
                ("7 sites are down".into(), "s0, s1, s2, s3, s4, 2 more".into()),
                ("2 sites are up again".into(), "a, b".into()),
            ]
        );
    }

    #[test]
    fn only_the_latest_news_about_a_site_counts() {
        assert_eq!(compose(vec![change("a", false), change("a", true)]).len(), 1);
    }
}
