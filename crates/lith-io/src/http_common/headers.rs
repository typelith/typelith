//! HeaderBlock. Incoming maps are already bounded by the HTTP parser.
//! Outbound blocks, including forwarded blocks, always cross the validator.
use super::{MAX_SENT_HEADERS, MAX_SENT_HEADER_BYTES, NetError, err};
use hyper::{HeaderMap, header::{HeaderName, HeaderValue}};

pub fn encode(map: &HeaderMap) -> Vec<u8> {
    let mut out = Vec::with_capacity(2 + map.iter().map(|(k,v)| 6 + k.as_str().len() + v.as_bytes().len()).sum::<usize>());
    out.extend((map.len() as u16).to_le_bytes());
    for (key, value) in map {
        let name = key.as_str().as_bytes();
        let bytes = value.as_bytes();
        out.extend((name.len() as u16).to_le_bytes());
        out.extend((bytes.len() as u32).to_le_bytes());
        out.extend(name);
        out.extend(bytes);
    }
    out
}

fn invalid() -> NetError {
    err("E_PROTOCOL", "write", "", "invalid HTTP HeaderBlock")
}
fn take<'a>(data: &mut &'a [u8], len: usize) -> Result<&'a [u8], NetError> {
    data.split_off(..len).ok_or_else(invalid)
}

/// A head to send; the framing fields are the host's.
pub fn outbound(data: &[u8]) -> Result<HeaderMap, NetError> {
    fields(data, false)
}
/// A response's head. `length`: it states the length of a body it does not carry (HEAD), so `content-length` stays.
pub fn response(data: &[u8], length: bool) -> Result<HeaderMap, NetError> {
    fields(data, length)
}
fn fields(mut data: &[u8], length: bool) -> Result<HeaderMap, NetError> {
    let count = u16::from_le_bytes(take(&mut data, 2)?.try_into().unwrap()) as usize;
    if count > MAX_SENT_HEADERS || data.len() > MAX_SENT_HEADER_BYTES + 2 * count { return Err(invalid()); }
    let mut fields = HeaderMap::with_capacity(count);
    for _ in 0..count {
        let n = u16::from_le_bytes(take(&mut data, 2)?.try_into().unwrap()) as usize;
        let v = u32::from_le_bytes(take(&mut data, 4)?.try_into().unwrap()) as usize;
        let name = HeaderName::from_bytes(take(&mut data, n)?).map_err(|_| invalid())?;
        let value = HeaderValue::from_bytes(take(&mut data, v)?).map_err(|_| invalid())?;
        fields.append(name, value);
    }
    if !data.is_empty() { return Err(invalid()); }
    let mut remove = Vec::new();
    for list in fields.get_all("connection") {
        for token in list.to_str().map_err(|_| invalid())?.split(',') {
            let token = token.trim();
            if !token.is_empty() { remove.push(HeaderName::from_bytes(token.as_bytes()).map_err(|_| invalid())?); }
        }
    }
    for key in remove { fields.remove(key); }
    // Keep proxy-authorization on the initial hop; cross-origin redirect stripping lives in fetch-client.ts.
    if !length { fields.remove("content-length"); }
    for key in ["connection","keep-alive","proxy-connection","te","trailer","transfer-encoding","upgrade","host","proxy-authenticate"] {
        fields.remove(key);
    }
    Ok(fields)
}

#[test]
fn raw_values_cookies_and_connection_nominations() {
    let mut map = HeaderMap::new();
    map.append("x", HeaderValue::from_bytes(&[0x80,0xff]).unwrap());
    map.append("set-cookie", "a=1; Expires=Wed, 21 Oct".parse().unwrap());
    map.append("set-cookie", "b=2".parse().unwrap());
    map.append("connection", "X-Secret, keep-alive".parse().unwrap());
    map.append("x-secret", "private".parse().unwrap());
    map.append("host", "old".parse().unwrap());
    let mut many = HeaderMap::new();
    for n in 0..150 { many.append("set-cookie", n.into()); }
    assert_eq!(outbound(&encode(&many)).unwrap().len(), 150);
    let mut bytes = encode(&map);
    let out = outbound(&bytes).unwrap();
    assert_eq!(out.len(), 3);
    let out: Vec<_> = out.iter().map(|(k,v)| (k.as_str(), v.as_bytes())).collect();
    assert_eq!(out[0].1, [0x80,0xff]);
    assert_eq!(out[1].1, b"a=1; Expires=Wed, 21 Oct");
    assert_eq!(out[2].1, b"b=2");
    for i in 0..bytes.len() { assert!(outbound(&bytes[..i]).is_err()); }
    bytes.push(1);
    assert!(outbound(&bytes).is_err());
    bytes[4..8].fill(255);
    assert!(outbound(&bytes).is_err());
}
