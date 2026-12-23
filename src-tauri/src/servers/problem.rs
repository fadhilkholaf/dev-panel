//! Turns what ssh prints when it fails into an explanation.

use crate::error::{AppError, ErrorCode};

pub struct Problem {
    pub error: AppError,
    /// The connection may have worked for a while, so a command may have run.
    pub maybe_ran: bool,
}

pub fn explain(host: &str, stderr: &str) -> Problem {
    let has = |text: &str| stderr.contains(text);
    let any = |texts: &[&str]| texts.iter().any(|text| stderr.contains(text));
    let known = |code, message: String| Problem { error: AppError::new(code, message).with_detail(stderr), maybe_ran: false };

    // Host keys first: ssh prints other complaints after these.
    if any(&["REVOKED HOST KEY", "revoked by file"]) {
        return known(ErrorCode::HostKeyChanged, format!(
            "\"{host}\", or a jump host on the way to it, uses a host key that is marked as revoked in your SSH setup. Nothing was sent. Do not connect until whoever runs the server has explained this."
        ));
    }
    if has("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        let mut problem = known(ErrorCode::HostKeyChanged, format!(
            "\"{host}\", or a jump host on the way to it, shows a different host key than before. Someone may be intercepting the connection, or the server was reinstalled. Nothing was sent. The text below names the host and the new fingerprint. Compare it with the real one, from the server's console or its provider, before you remove the old key from known_hosts."
        ));
        // The facts, without the banner above them.
        if let Some(start) = stderr.find("The fingerprint for") {
            problem.error = problem.error.with_detail(&stderr[start..]);
        }
        return problem;
    }
    if any(&["Host key verification failed", "host key is known for"]) {
        return known(ErrorCode::HostKeyUnknown, format!(
            "The host key of \"{host}\", or of a jump host on the way to it, is not in your known_hosts file, so there is no way to tell whether this is the right server. Nothing was sent. Run \"ssh {host}\" in a terminal, compare the fingerprint it shows with the real one, and accept it there if they match."
        ));
    }
    if any(&["Permission denied (", "Too many authentication failures", "No more authentication methods"]) {
        // Only a warning by itself: another key may have worked.
        if has("UNPROTECTED PRIVATE KEY FILE") {
            return known(ErrorCode::SshAuth, "ssh ignored a private key because other users of this computer can read the file. Restrict access to it and try again.".into());
        }
        return known(ErrorCode::SshAuth, format!(
            "\"{host}\" accepted none of your keys. If your key has a passphrase, load it into ssh-agent with ssh-add first, because this app never asks for one. Also check the user name in your SSH config."
        ));
    }
    if has("Could not resolve hostname") {
        return known(ErrorCode::Unreachable, format!(
            "\"{host}\" was not found. Check the spelling, your SSH config and your network connection."
        ));
    }
    if any(&["Bad configuration option", "Bad owner or permissions", "terminating, ", "keyword "]) {
        return known(ErrorCode::Ssh, "ssh cannot use your SSH config. The detail says where the problem is.".into());
    }
    if has("Unable to negotiate") {
        return known(ErrorCode::Ssh, format!("Your ssh and \"{host}\" have no encryption method in common."));
    }
    // Not "UNKNOWN port": behind a jump host, ssh says that after the login too.
    if any(&["connect to host", "kex_exchange_identification", "banner exchange"]) {
        return known(ErrorCode::Unreachable, format!(
            "\"{host}\" could not be reached. The server or its SSH service may be down, or a firewall is in the way."
        ));
    }
    // ssh says nothing at all if the server just closes the session.
    let lost = stderr.trim().is_empty() || any(&["closed by remote host", "Connection closed by", "Connection reset", "not responding", "send disconnect", "Broken pipe"]);
    let (code, message) = if lost {
        (ErrorCode::Unreachable, format!("The connection to \"{host}\" was lost."))
    } else {
        (ErrorCode::Ssh, format!("ssh could not complete the connection to \"{host}\"."))
    };
    Problem { error: AppError::new(code, message).with_detail(stderr), maybe_ran: true }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(stderr: &str) -> ErrorCode {
        explain("web", stderr).error.code
    }

    #[test]
    fn host_key_problems_are_told_apart() {
        let unknown = "No ED25519 host key is known for web and you have requested strict checking.\r\nHost key verification failed.\r\n";
        assert_eq!(code(unknown), ErrorCode::HostKeyUnknown);
        let changed = "@@@\r\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\n@@@\r\nHost key for web has changed and you have requested strict checking.\r\nHost key verification failed.\r\n";
        assert_eq!(code(changed), ErrorCode::HostKeyChanged);
        // A jump host fails first; the outer ssh then only sees a closed connection.
        let jump = format!("{unknown}kex_exchange_identification: Connection closed by remote host\r\nConnection closed by UNKNOWN port 65535\r\n");
        assert_eq!(code(&jump), ErrorCode::HostKeyUnknown);
        for text in [unknown, changed, &jump] {
            assert!(!explain("web", text).maybe_ran);
        }
    }

    #[test]
    fn a_changed_key_shows_the_fingerprint_first() {
        let stderr = "@@@\nWARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nThe fingerprint for the ED25519 key sent by the remote host is\nSHA256:abc.\nHost key verification failed.";
        assert!(explain("web", stderr).error.detail.unwrap().starts_with("The fingerprint for the ED25519 key sent by the remote host is\nSHA256:abc."));
    }

    #[test]
    fn other_failures_are_recognised() {
        for (stderr, expected, maybe_ran) in [
            ("deploy@web: Permission denied (publickey).", ErrorCode::SshAuth, false),
            ("ssh: Could not resolve hostname web: No such host is known.", ErrorCode::Unreachable, false),
            ("ssh: connect to host web port 22: Connection refused", ErrorCode::Unreachable, false),
            ("ssh: connect to host web port 22: Connection timed out", ErrorCode::Unreachable, false),
            ("C:/Users/x/.ssh/config: line 3: Bad configuration option: foo", ErrorCode::Ssh, false),
            ("Unable to negotiate with 192.0.2.1 port 22: no matching host key type found.", ErrorCode::Ssh, false),
            ("Connection to web closed by remote host.", ErrorCode::Unreachable, true),
            ("Timeout, server web not responding.", ErrorCode::Unreachable, true),
            ("client_loop: ssh_packet_write_poll: Connection to UNKNOWN port 65535: Broken pipe", ErrorCode::Unreachable, true),
            ("@ WARNING: UNPROTECTED PRIVATE KEY FILE! @\nLoad key \"id\": bad permissions\nConnection to web closed by remote host.", ErrorCode::Unreachable, true),
            ("@ WARNING: UNPROTECTED PRIVATE KEY FILE! @\ndeploy@web: Permission denied (publickey).", ErrorCode::SshAuth, false),
            ("Host key ED25519 SHA256:x revoked by file C:/x\nHost key verification failed.", ErrorCode::HostKeyChanged, false),
            ("", ErrorCode::Unreachable, true),
            ("something new", ErrorCode::Ssh, true),
        ] {
            let problem = explain("web", stderr);
            assert_eq!((problem.error.code, problem.maybe_ran), (expected, maybe_ran), "{stderr}");
        }
    }
}
