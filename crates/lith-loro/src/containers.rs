use super::{fail, Document};
use loro::{
    ContainerID, ContainerTrait, ExpandType, LoroList, LoroMap, LoroText, LoroTree,
    LoroValue, StyleConfig, StyleConfigMap, ToJson, TreeID, ValueOrContainer,
};

// Only user data (JSON-valued map/list entries and marks) uses JSON.
// Container identities, snapshots and clocks use Loro's own codecs.
fn value(input: &str) -> lith::Result<LoroValue> {
    serde_json::from_str::<serde_json::Value>(input).map(Into::into).map_err(fail)
}

fn scalar(item: Option<ValueOrContainer>) -> lith::Result<Option<String>> {
    match item {
        Some(ValueOrContainer::Value(v)) => Ok(Some(v.to_json_value().to_string())),
        Some(_) => Err(fail("expected a scalar")),
        None => Ok(None),
    }
}

fn child(item: Option<ValueOrContainer>) -> lith::Result<String> {
    match item {
        Some(ValueOrContainer::Container(c)) => Ok(c.id().to_string()),
        _ => Err(fail("expected a child container")),
    }
}

fn parent(id: &str) -> lith::Result<Option<TreeID>> {
    if id.is_empty() { Ok(None) } else { TreeID::try_from(id).map(Some).map_err(fail) }
}

impl Document {
    fn resolve<C: ContainerTrait>(&self, key: &str) -> lith::Result<C> {
        let id = ContainerID::try_from(key).map_err(|_| fail("invalid container id"))?;
        self.doc.get_container(id).and_then(C::try_from_container)
            .filter(|c| !c.is_deleted()).ok_or_else(|| fail("missing or mismatched container"))
    }
}

#[lith::methods]
impl Document {
    pub fn text_root(&self, key: &str) -> String { self.doc.get_text(key).id().to_string() }
    pub fn map_root(&self, key: &str) -> String { self.doc.get_map(key).id().to_string() }
    pub fn list_root(&self, key: &str) -> String { self.doc.get_list(key).id().to_string() }
    pub fn tree_root(&self, key: &str) -> String { self.doc.get_tree(key).id().to_string() }

    pub fn styles(&self, after: Vec<String>, none: Vec<String>) {
        let mut config = StyleConfigMap::new();
        for (names, expand) in [(after, ExpandType::After), (none, ExpandType::None)] {
            for name in names { config.insert(name.into(), StyleConfig { expand }); }
        }
        self.doc.config_text_style(config);
    }

    pub fn text_length(&self, id: &str) -> lith::Result<u32> {
        Ok(self.resolve::<LoroText>(id)?.len_utf16() as u32)
    }

    pub fn text_content(&self, id: &str) -> lith::Result<String> {
        Ok(self.resolve::<LoroText>(id)?.to_string())
    }

    pub fn text_delta(&self, id: &str) -> lith::Result<String> {
        Ok(self.resolve::<LoroText>(id)?.get_richtext_value().to_json_value().to_string())
    }

    pub fn text_insert(&self, id: &str, pos: u32, s: &str) -> lith::Result<()> {
        self.resolve::<LoroText>(id)?.insert_utf16(pos as usize, s).map_err(fail)
    }

    pub fn text_delete(&self, id: &str, pos: u32, len: u32) -> lith::Result<()> {
        self.resolve::<LoroText>(id)?.delete_utf16(pos as usize, len as usize).map_err(fail)
    }

    pub fn mark(&self, id: &str, start: u32, end: u32, key: &str, v: &str) -> lith::Result<()> {
        self.resolve::<LoroText>(id)?.mark_utf16(start as usize..end as usize, key, value(v)?).map_err(fail)
    }

    pub fn unmark(&self, id: &str, start: u32, end: u32, key: &str) -> lith::Result<()> {
        self.resolve::<LoroText>(id)?.unmark_utf16(start as usize..end as usize, key).map_err(fail)
    }

    pub fn map_get(&self, id: &str, key: &str) -> lith::Result<Option<String>> {
        scalar(self.resolve::<LoroMap>(id)?.get(key))
    }

    pub fn map_set(&self, id: &str, key: &str, v: &str) -> lith::Result<()> {
        self.resolve::<LoroMap>(id)?.insert(key, value(v)?).map_err(fail)
    }

    pub fn map_delete(&self, id: &str, key: &str) -> lith::Result<()> {
        self.resolve::<LoroMap>(id)?.delete(key).map_err(fail)
    }

    pub fn map_keys(&self, id: &str) -> lith::Result<Vec<String>> {
        Ok(self.resolve::<LoroMap>(id)?.keys().map(|s| s.to_string()).collect())
    }

    pub fn map_child(&self, id: &str, key: &str) -> lith::Result<String> {
        child(self.resolve::<LoroMap>(id)?.get(key))
    }

    pub fn ensure_map(&self, id: &str, key: &str) -> lith::Result<String> {
        Ok(self.resolve::<LoroMap>(id)?.ensure_mergeable_map(key).map_err(fail)?.id().to_string())
    }

    pub fn ensure_list(&self, id: &str, key: &str) -> lith::Result<String> {
        Ok(self.resolve::<LoroMap>(id)?.ensure_mergeable_list(key).map_err(fail)?.id().to_string())
    }

    pub fn list_length(&self, id: &str) -> lith::Result<u32> {
        Ok(self.resolve::<LoroList>(id)?.len() as u32)
    }

    pub fn list_get(&self, id: &str, pos: u32) -> lith::Result<Option<String>> {
        scalar(self.resolve::<LoroList>(id)?.get(pos as usize))
    }

    pub fn list_insert(&self, id: &str, pos: u32, v: &str) -> lith::Result<()> {
        self.resolve::<LoroList>(id)?.insert(pos as usize, value(v)?).map_err(fail)
    }

    pub fn list_delete(&self, id: &str, pos: u32, len: u32) -> lith::Result<()> {
        self.resolve::<LoroList>(id)?.delete(pos as usize, len as usize).map_err(fail)
    }

    pub fn list_child(&self, id: &str, pos: u32) -> lith::Result<String> {
        child(self.resolve::<LoroList>(id)?.get(pos as usize))
    }

    pub fn is_text(&self, id: &str) -> bool { self.resolve::<LoroText>(id).is_ok() }

    pub fn insert_map(&self, id: &str, pos: u32) -> lith::Result<String> {
        Ok(self.resolve::<LoroList>(id)?.insert_container(pos as usize, LoroMap::new()).map_err(fail)?.id().to_string())
    }

    pub fn insert_text(&self, id: &str, pos: u32) -> lith::Result<String> {
        Ok(self.resolve::<LoroList>(id)?.insert_container(pos as usize, LoroText::new()).map_err(fail)?.id().to_string())
    }

    pub fn tree_create(&self, id: &str, p: &str) -> lith::Result<String> {
        Ok(self.resolve::<LoroTree>(id)?.create(parent(p)?).map_err(fail)?.to_string())
    }

    pub fn tree_move(&self, id: &str, node: &str, p: &str) -> lith::Result<()> {
        self.resolve::<LoroTree>(id)?.mov(TreeID::try_from(node).map_err(fail)?, parent(p)?).map_err(fail)
    }

    pub fn tree_delete(&self, id: &str, node: &str) -> lith::Result<()> {
        self.resolve::<LoroTree>(id)?.delete(TreeID::try_from(node).map_err(fail)?).map_err(fail)
    }

    pub fn tree_meta(&self, id: &str, node: &str) -> lith::Result<String> {
        Ok(self.resolve::<LoroTree>(id)?.get_meta(TreeID::try_from(node).map_err(fail)?).map_err(fail)?.id().to_string())
    }

    pub fn tree_value(&self, id: &str) -> lith::Result<String> {
        Ok(self.resolve::<LoroTree>(id)?.get_value_with_meta().to_json_value().to_string())
    }
}
