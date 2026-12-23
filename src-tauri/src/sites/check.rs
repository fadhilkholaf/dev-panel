//! One request to a site, and what came of it.

use std::error::Error;
use std::io::ErrorKind;
use std::time::{Duration, Instant};

use reqwest::header::LOCATION;
use reqwest::redirect::Policy;
use reqwest::Url;

use crate::model::Site;
use crate::validate;

const MAX_REDIRECTS: usize = 5;
const MAX_REASON: usize = 300;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub http_status: Option<u16>,
    pub took: Option<Duration>,
    /// Why the site does not count as up. None if it does.
    pub problem: Option<String>,
}

impl Answer {
    fn failed(problem: impl Into<String>) -> Self {
        Self { http_status: None, took: None, problem: Some(problem.into()) }
    }
}

pub struct Client {
    pub user_agent: String,
}

impl Client {
    /// A new one for every check. It reads the proxy settings only when it is
    /// made, and a connection that was kept open would hide an expired
    /// certificate.
    fn connect_to(&self, url: &Url) -> reqwest::Result<reqwest::Client> {
        let client = reqwest::Client::builder()
            .user_agent(&self.user_agent)
            .redirect(Policy::limited(MAX_REDIRECTS))
            .referer(false);
        // To a proxy, "localhost" would be the proxy itself.
        let client = if place(url) == Place::ThisComputer { client.no_proxy() } else { client };
        client.build()
    }

    /// Up means: it answered in time, over a trusted connection, and the final
    /// status is not an error. The page itself is not read.
    pub async fn check(&self, site: &Site) -> Answer {
        // Checked again, since the settings file can be edited.
        let url = match validate::site_url(&site.url) {
            Ok(url) => url,
            Err(e) => return Answer::failed(e.message),
        };
        let limit = Duration::from_secs(site.timeout_secs.clamp(1, validate::MAX_TIMEOUT_SECS).into());
        let client = match self.connect_to(&url) {
            Ok(client) => client,
            Err(e) => return Answer::failed(explain(&e, limit)),
        };
        let started = Instant::now();
        match client.get(url).timeout(limit).send().await {
            Ok(response) => {
                let status = response.status();
                let problem = if status.is_client_error() || status.is_server_error() {
                    let reason = status.canonical_reason().map(|r| format!(" ({r})")).unwrap_or_default();
                    Some(format!("It answered with the error {}{reason}.", status.as_u16()))
                } else if status.is_redirection() && response.headers().contains_key(LOCATION) {
                    // Every redirect that could be followed was.
                    Some("It redirects to something that is not a web address.".into())
                } else {
                    None
                };
                Answer { http_status: Some(status.as_u16()), took: Some(started.elapsed()), problem }
            }
            Err(e) => Answer::failed(explain(&e, limit)),
        }
    }
}

fn explain(error: &reqwest::Error, limit: Duration) -> String {
    if error.is_timeout() {
        let seconds = limit.as_secs();
        return format!("No answer within {seconds} second{}.", if seconds == 1 { "" } else { "s" });
    }
    if error.is_redirect() {
        return format!("It redirects in a circle or more than {MAX_REDIRECTS} times.");
    }
    let mut causes = Vec::new();
    let mut next = error.source();
    while let Some(cause) = next {
        causes.push(cause);
        next = cause.source();
    }
    let kind = causes.iter().rev().find_map(|cause| Some(cause.downcast_ref::<std::io::Error>()?.kind()));
    if causes.iter().any(|cause| cause.to_string().contains("dns error")) {
        return "Its name could not be found. Check the address.".into();
    }
    match kind {
        Some(ErrorKind::ConnectionRefused) => {
            return "The connection was refused. The web server may not be running.".into();
        }
        Some(ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted | ErrorKind::UnexpectedEof) => {
            return "The connection was closed before it answered.".into();
        }
        _ => {}
    }
    // The innermost cause says it best, e.g. what is wrong with a certificate.
    // It never holds the address, which could contain a token.
    let reason: String = causes
        .last()
        .map(|cause| cause.to_string())
        .unwrap_or_default()
        // The text before it says the same in words.
        .split(" (os error ")
        .next()
        .unwrap_or_default()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_REASON)
        .collect();
    let what = if error.is_connect() { "Could not connect" } else { "It did not answer properly" };
    match reason.trim() {
        "" => format!("{what}."),
        reason => format!("{what}: {reason}"),
    }
}

/// Whether the site is on this computer or in the local network, so that it can
/// be reached without the internet.
pub fn place(url: &Url) -> Place {
    match url.host() {
        Some(url::Host::Domain(name)) if name == "localhost" || name.ends_with(".localhost") => Place::ThisComputer,
        Some(url::Host::Ipv4(ip)) if ip.is_loopback() => Place::ThisComputer,
        Some(url::Host::Ipv6(ip)) if ip.is_loopback() => Place::ThisComputer,
        Some(url::Host::Ipv4(ip)) if ip.is_private() || ip.is_link_local() => Place::LocalNetwork,
        Some(url::Host::Ipv6(ip)) if ip.is_unique_local() || ip.is_unicast_link_local() => Place::LocalNetwork,
        _ => Place::Elsewhere,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    ThisComputer,
    LocalNetwork,
    Elsewhere,
}
