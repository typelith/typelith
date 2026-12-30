//! Hyper retains the read-ahead buffer on both sides of the upgrade.
//! Tungstenite owns framing, fragmentation and UTF-8; `ws::drive` orders the control replies.
use super::*;
use hyper::header::HeaderValue;
use hyper::HeaderMap;
use tokio_tungstenite::tungstenite::{handshake::server::create_response, protocol::Role};
use crate::ws::{failure, frames, protocols, single, MAX_MESSAGE, PROTOCOL};

/// What a server may set as the limit of a message at most.
const LARGEST_MESSAGE: usize = 1 << 30;
use crate::probe::{table, SocketParts};
pub use crate::ws::{BinaryWrite, Event, Socket};

pub(super) struct Upgrade {
    /// URL and headers of the request, kept while a client of the inspector watches.
    watched: Option<Box<(String, HeaderMap)>>,
    pending: hyper::upgrade::OnUpgrade,
    response: Response<Outgoing>,
    offered: Vec<String>,
    commit: Option<oneshot::Sender<hyper::upgrade::OnUpgrade>>,
}

pub(super) fn wanted(headers: &hyper::HeaderMap) -> bool {
    headers.get_all("upgrade").iter().any(|v| v.to_str().is_ok_and(|v| v.split(',').any(|t| t.trim().eq_ignore_ascii_case("websocket"))))
}

pub(super) fn handshake(request: &mut Request<Incoming>) -> Option<Upgrade> {
    let headers = request.headers();
    // A canonical base64 nonce of exactly 16 bytes has four zero pad bits.
    let key = single(headers, "sec-websocket-key")?.as_bytes();
    if key.len() != 24 || &key[22..] != b"==" || !b"AQgw".contains(&key[21])
        || !key[..21].iter().all(|c| c.is_ascii_alphanumeric() || b"+/".contains(c))
        || single(headers, "sec-websocket-version")? != "13"
        || !single(headers, "upgrade")?.eq_ignore_ascii_case("websocket")
        || !single(headers, "connection")?.split(',').any(|t| t.trim().eq_ignore_ascii_case("upgrade"))
    { return None; }
    let mut offered = Vec::new();
    for header_val in headers.get_all(PROTOCOL) {
        let text = header_val.to_str().ok()?;
        for token in protocols(text)? {
            if offered.iter().any(|seen: &String| seen.eq_ignore_ascii_case(token)) {
                return None;
            }
            offered.push(token.to_owned());
        }
    }
    let mut head = Request::builder().method(request.method()).version(request.version()).uri(request.uri());
    *head.headers_mut()? = headers.clone();
    let response = create_response(&head.body(()).ok()?).ok()?;
    Some(Upgrade {
        watched: table().map(|_| Box::new((format!("ws://{}{}", single(headers, "host").unwrap_or_default(), request.uri()), headers.clone()))),
        pending: hyper::upgrade::on(request),
        response: response.map(|_| Outgoing::full(Bytes::new())),
        offered, commit: None,
    })
}
impl Exchange {
    /// `max_message` of 0 is the default limit; see [`Socket`].
    pub fn upgrade_web_socket(&mut self, protocol: String, max_message: usize) -> Result<Socket, NetError> {
        if max_message > LARGEST_MESSAGE { return Err(failure("maxMessageSize is at most 1 GiB")); }
        let max = if max_message == 0 { MAX_MESSAGE } else { max_message };
        let upgrade = self.upgrade.as_mut().ok_or_else(|| failure("not a WebSocket request"))?;
        if upgrade.commit.is_some() || self.responder.is_none() { return Err(failure("already reserved")); }
        if !protocol.is_empty() {
            if !upgrade.offered.contains(&protocol) { return Err(failure("unoffered protocol")); }
            upgrade.response.headers_mut().insert(PROTOCOL, HeaderValue::from_str(&protocol).map_err(failure)?);
        }
        let (tx, rx) = oneshot::channel(); upgrade.commit = Some(tx);
        let probe = upgrade.watched.as_deref().and_then(|(url, headers)| {
            table().and_then(|t| (t.socket)(&SocketParts { url, headers, client: false }))
        });
        let opened = probe.clone().map(|p| (p, upgrade.response.headers().clone()));
        Ok(Socket::start(max, async move {
            let pending = rx.await.map_err(failure)?;
            if let Some((probe, response)) = &opened {
                probe.opened(response);
            }
            Ok((frames(pending, Role::Server, max).await?, protocol))
        }, probe))
    }
    pub fn finish_upgrade(&mut self, commit: bool) -> Result<(), NetError> {
        let upgrade = self.upgrade.take();
        if !commit { return Ok(()); }
        let upgrade = upgrade.ok_or_else(|| failure("no upgrade"))?;
        let tx = upgrade.commit.ok_or_else(|| failure("no reservation"))?;
        self.responder.take().ok_or_else(|| failure("already responded"))?
            .send(upgrade.response).map_err(|_| failure("client disconnected"))?;
        tx.send(upgrade.pending).map_err(|_| failure("socket dropped"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect_offered(headers: &hyper::HeaderMap) -> Option<Vec<String>> {
        let mut offered = Vec::new();
        for header_val in headers.get_all(PROTOCOL) {
            let text = header_val.to_str().ok()?;
            for token in protocols(text)? {
                if offered.iter().any(|seen: &String| seen.eq_ignore_ascii_case(token)) {
                    return None;
                }
                offered.push(token.to_owned());
            }
        }
        Some(offered)
    }

    #[test]
    fn multi_header_sec_websocket_protocol_collects_all_and_rejects_duplicates() {
        let mut h = hyper::HeaderMap::new();
        h.append(PROTOCOL, HeaderValue::from_static("chat, superchat"));
        h.append(PROTOCOL, HeaderValue::from_static("json.v1"));
        assert_eq!(collect_offered(&h).unwrap(), vec!["chat", "superchat", "json.v1"]);

        h.append(PROTOCOL, HeaderValue::from_static("CHAT"));
        assert!(collect_offered(&h).is_none());
    }
}
