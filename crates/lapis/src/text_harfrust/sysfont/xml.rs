//! Minimal XML scanner for font configurations: Android fonts.xml and fontconfig fonts.conf need only elements, attributes and text,
//! no namespaces, DTD or validation. It builds a tree (element name, attributes, children, direct text); comments / processing instructions / DOCTYPE are skipped,
//! CDATA is text, entities are only the five predefined and numeric references. Broken input (unbalanced or unterminated tags) gives None: callers treat the configuration as absent.

/// One element
#[derive(Debug, Default)]
pub struct Element {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<Element>,
    /// Direct text (not that of children), trimmed.
    pub text: String,
}

impl Element {
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    /// Child elements named `name`
    pub fn kids<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Element> + 'a {
        self.children.iter().filter(move |c| c.name == name)
    }
}

fn decode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';') else { break };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if ent.starts_with("#x") || ent.starts_with("#X") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Scan a document and return the root element.
pub fn parse(src: &str) -> Option<Element> {
    // The bottom of the stack is a virtual document node.
    let mut stack: Vec<Element> = vec![Element::default()];
    let mut text = String::new();
    let mut rest = src;
    while let Some(lt) = rest.find('<') {
        text.push_str(&decode(&rest[..lt]));
        rest = &rest[lt..];
        if let Some(r) = rest.strip_prefix("<!--") {
            rest = &r[r.find("-->")? + 3..];
        } else if let Some(r) = rest.strip_prefix("<![CDATA[") {
            let end = r.find("]]>")?;
            text.push_str(&r[..end]);
            rest = &r[end + 3..];
        } else if rest.starts_with("<?") {
            rest = &rest[rest.find("?>")? + 2..];
        } else if rest.starts_with("<!") {
            // DOCTYPE (possibly with an [internal subset])
            let bytes = rest.as_bytes();
            let (mut depth, mut i) = (0i32, 0usize);
            loop {
                match *bytes.get(i)? {
                    b'[' => depth += 1,
                    b']' => depth -= 1,
                    b'>' if depth <= 0 => break,
                    _ => {}
                }
                i += 1;
            }
            rest = &rest[i + 1..];
        } else if let Some(r) = rest.strip_prefix("</") {
            let end = r.find('>')?;
            let name = r[..end].trim();
            let mut el = stack.pop()?;
            if el.name != name || stack.is_empty() {
                return None;
            }
            el.text.push_str(text.trim());
            text.clear();
            stack.last_mut()?.children.push(el);
            rest = &r[end + 1..];
        } else {
            let r = &rest[1..];
            let (el, after, closed) = start_tag(r)?;
            stack.last_mut()?.text.push_str(text.trim());
            text.clear();
            if closed {
                stack.last_mut()?.children.push(el);
            } else {
                stack.push(el);
            }
            rest = after;
        }
    }
    if stack.len() != 1 {
        return None;
    }
    stack.pop()?.children.into_iter().next()
}

/// Start tag (after `<`): element, rest after the tag, whether self-closing.
fn start_tag(r: &str) -> Option<(Element, &str, bool)> {
    let name_end = r.find(|c: char| c.is_whitespace() || c == '>' || c == '/')?;
    let mut el = Element { name: r[..name_end].to_string(), ..Element::default() };
    if el.name.is_empty() {
        return None;
    }
    let mut s = &r[name_end..];
    loop {
        s = s.trim_start();
        if let Some(t) = s.strip_prefix("/>") {
            return Some((el, t, true));
        }
        if let Some(t) = s.strip_prefix('>') {
            return Some((el, t, false));
        }
        let eq = s.find('=')?;
        let key = s[..eq].trim().to_string();
        let v = s[eq + 1..].trim_start();
        let quote = v.chars().next().filter(|c| *c == '"' || *c == '\'')?;
        let close = v[1..].find(quote)?;
        el.attrs.push((key, decode(&v[1..1 + close])));
        s = &v[close + 2..];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_elements_attributes_and_text() {
        let doc = r#"<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd" [ <!ENTITY x "y"> ]>
<!-- top comment -->
<familyset version="23">
  <family name="sans-serif">
    <font weight="400" style="normal">Roboto-Regular.ttf<axis tag="wdth" stylevalue="100"/>
    </font>
    <font weight="700" style="normal" postScriptName='Roboto-Bold'>Roboto &amp; Bold.ttf</font>
  </family>
  <alias name="arial" to="sans-serif" />
  <family lang="zh-Hans"><font index="2"><![CDATA[NotoSansCJK-Regular.ttc]]></font></family>
</familyset>"#;
        let root = parse(doc).expect("parses");
        assert_eq!(root.name, "familyset");
        assert_eq!(root.attr("version"), Some("23"));
        let fams: Vec<_> = root.kids("family").collect();
        assert_eq!(fams.len(), 2);
        let fonts: Vec<_> = fams[0].kids("font").collect();
        assert_eq!(fonts[0].text, "Roboto-Regular.ttf");
        assert_eq!(fonts[1].text, "Roboto & Bold.ttf");
        assert_eq!(fonts[1].attr("postScriptName"), Some("Roboto-Bold"));
        assert_eq!(root.kids("alias").next().unwrap().attr("to"), Some("sans-serif"));
        assert_eq!(fams[1].kids("font").next().unwrap().text, "NotoSansCJK-Regular.ttc");
        assert_eq!(decode("&#x4E2D;&#25991;&bogus;"), "中文&bogus;");
    }

    #[test]
    fn refuses_broken_documents() {
        assert!(parse("<a><b></a>").is_none());
        assert!(parse("<a>").is_none());
        assert!(parse("<a x=1/>").is_none());
        assert!(parse("<!-- never closed").is_none());
    }
}
