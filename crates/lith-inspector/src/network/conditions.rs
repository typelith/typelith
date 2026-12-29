use crate::{value, Fields, Value};
use std::time::Duration;

#[derive(Default, Clone, Copy)]
pub struct Conditions {
    pub offline: bool,
    pub latency: Duration,
    pub download: f64,
    pub upload: f64,
}
fn rate(v: &Value) -> Result<f64, &'static str> {
    v.as_f64().filter(|n| *n >= -1.).ok_or("Invalid throughput")
}
impl Conditions {
    fn parse(p: &Value, offline: bool) -> Result<Self, &'static str> {
        let ms = p
            .field("latency")
            .as_f64()
            .filter(|n| *n >= 0. && *n <= 86400000.)
            .ok_or("Invalid latency")?;
        Ok(Self {
            offline,
            latency: Duration::try_from_secs_f64(ms / 1000.).unwrap_or(Duration::ZERO),
            download: rate(p.field("downloadThroughput"))?,
            upload: rate(p.field("uploadThroughput"))?,
        })
    }
    pub fn delay(rate: f64, bytes: usize) -> Duration {
        if rate > 0. {
            Duration::try_from_secs_f64((bytes as f64 / rate).min(86400.)).unwrap_or(Duration::ZERO)
        } else {
            Duration::ZERO
        }
    }
}
#[derive(Default)]
pub(super) struct Rules {
    owner: String,
    offline: bool,
    entries: Vec<(String, Conditions)>,
    state: Option<(String, Conditions)>,
}
impl Rules {
    pub fn is_empty(&self) -> bool {
        !self.offline && self.entries.is_empty()
    }
    pub fn disconnect(&mut self, owner: &str) {
        if self.owner == owner {
            self.entries.clear();
            self.offline = false
        }
        if self.state.as_ref().is_some_and(|s| s.0 == owner) {
            self.state = None
        }
    }
    pub fn select(&self, url: &str) -> Conditions {
        self.entries
            .iter()
            .find(|(pattern, _)| matches_url(pattern, url))
            .map(|(_, c)| *c)
            .unwrap_or(Conditions {
                offline: self.offline,
                ..Default::default()
            })
    }
    pub fn command(&mut self, owner: &str, method: &str, p: &Value) -> super::Reply {
        use super::{ErrorCode, RpcError};
        let invalid = |message| RpcError::new(ErrorCode::InvalidParams, message);
        let offline = || {
            p.field("offline")
                .as_bool()
                .ok_or_else(|| invalid("Missing offline"))
        };
        match method {
            "Network.emulateNetworkConditionsByRule" => {
                let offline = offline()?;
                let mut entries = vec![];
                let mut ids = vec![];
                for rule in p
                    .field("matchedNetworkConditions")
                    .as_array()
                    .ok_or_else(|| invalid("Missing rules"))?
                {
                    let pattern = rule
                        .field("urlPattern")
                        .as_str()
                        .ok_or_else(|| invalid("Missing urlPattern"))?;
                    entries.push((
                        pattern.into(),
                        Conditions::parse(rule, offline).map_err(invalid)?,
                    ));
                    ids.push(format!("{}-{}", owner, ids.len()));
                }
                self.owner = owner.into();
                self.offline = offline;
                self.entries = entries;
                Ok(value!({"ruleIds":ids}))
            }
            "Network.overrideNetworkState" | "Network.emulateNetworkConditions" => {
                let offline = offline()?;
                let c = Conditions::parse(p, offline).map_err(invalid)?;
                // State override is separate from transport emulation (Navigator).
                self.state = Some((owner.into(), c));
                if method == "Network.emulateNetworkConditions" {
                    self.owner = owner.into();
                    self.offline = offline;
                    self.entries = vec![(String::new(), c)];
                }
                Ok(value!({}))
            }
            _ => Err(RpcError::new(
                ErrorCode::UnknownMethod,
                "Unknown network command",
            )),
        }
    }
}
fn matches_url(pattern: &str, mut url: &str) -> bool {
    if pattern.is_empty() {
        return true;
    }
    let mut parts = pattern.split('*');
    let Some(rest) = url.strip_prefix(parts.next().unwrap()) else {
        return false;
    };
    url = rest;
    let Some(last) = parts.next_back() else {
        return url.is_empty();
    };
    let Some(rest) = url.strip_suffix(last) else {
        return false;
    };
    url = rest;
    for part in parts {
        let Some((_, rest)) = url.split_once(part) else {
            return false;
        };
        url = rest;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_matching_rule_and_independent_state_override() {
        let mut rules = Rules::default();
        let p = value!({"offline":false,"matchedNetworkConditions":[
            {"urlPattern":"https://*/slow/*","latency":25,"uploadThroughput":8,"downloadThroughput":16},
            {"urlPattern":"","latency":5,"uploadThroughput":-1,"downloadThroughput":-1}
        ]});
        let result = rules
            .command("a", "Network.emulateNetworkConditionsByRule", &p)
            .unwrap();
        assert_eq!(result.field("ruleIds").as_array().unwrap().len(), 2);
        let slow = rules.select("https://localhost/slow/request");
        assert_eq!(slow.latency, Duration::from_millis(25));
        assert_eq!(
            Conditions::delay(slow.download, 8),
            Duration::from_millis(500)
        );
        assert_eq!(Conditions::delay(slow.upload, 8), Duration::from_secs(1));
        let offline =
            value!({"offline":true,"latency":0,"downloadThroughput":-1,"uploadThroughput":-1});
        rules
            .command("b", "Network.overrideNetworkState", &offline)
            .unwrap();
        assert!(rules.state.as_ref().unwrap().1.offline);
        assert!(!rules.select("https://localhost/").offline);
        assert_eq!(
            rules.select("https://localhost/").latency,
            Duration::from_millis(5)
        );
        rules.disconnect("b");
        assert!(rules.state.is_none());
        rules.disconnect("a");
        assert!(rules.is_empty());
    }
}
