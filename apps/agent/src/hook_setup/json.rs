//! Validated edits retain foreign JSON values verbatim; owned groups and separators may change.
use serde::{de::Visitor, Deserialize, Deserializer};
use serde_json::{value::RawValue, Value};
use std::{collections::BTreeSet, fmt, ops::Range};

pub(super) const MAXIMUM: usize = 256 * 1024;
#[derive(Debug, PartialEq)]
pub(super) enum Fault {
    Invalid,
    Stale,
    Conflict,
}
type Result<T> = std::result::Result<T, Fault>;

struct Object<'a>(Vec<(String, &'a RawValue)>);
impl<'de> Deserialize<'de> for Object<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct Fields;
        impl<'de> Visitor<'de> for Fields {
            type Value = Object<'de>;
            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an object with unique keys")
            }
            fn visit_map<M: serde::de::MapAccess<'de>>(
                self,
                mut map: M,
            ) -> std::result::Result<Self::Value, M::Error> {
                let mut fields: Vec<(String, &'de RawValue)> = Vec::new();
                let mut seen = BTreeSet::new();
                while let Some((key, value)) = map.next_entry::<String, &'de RawValue>()? {
                    if !seen.insert(key.clone()) {
                        return Err(serde::de::Error::custom("duplicate key"));
                    }
                    fields.push((key, value));
                }
                Ok(Object(fields))
            }
        }
        deserializer.deserialize_map(Fields)
    }
}
fn decode<'a, T: Deserialize<'a>>(input: &'a str) -> Result<T> {
    serde_json::from_str(input).map_err(|_| Fault::Invalid)
}
fn validate(value: &RawValue, depth: u8) -> Result<()> {
    if depth >= 64 {
        return Err(Fault::Invalid);
    }
    match value.get().as_bytes()[0] {
        b'{' => {
            for (_, value) in decode::<Object<'_>>(value.get())?.0 {
                validate(value, depth + 1)?;
            }
        }
        b'[' => {
            for value in decode::<Vec<&RawValue>>(value.get())? {
                validate(value, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}
fn span(input: &str, value: &RawValue) -> Result<Range<usize>> {
    let start = (value.get().as_ptr() as usize)
        .checked_sub(input.as_ptr() as usize)
        .ok_or(Fault::Invalid)?;
    let end = start.checked_add(value.get().len()).ok_or(Fault::Invalid)?;
    (end <= input.len())
        .then_some(start..end)
        .ok_or(Fault::Invalid)
}
fn encoded(value: &Value) -> Result<String> {
    serde_json::to_string(value).map_err(|_| Fault::Invalid)
}
pub(super) fn document(input: &str) -> Result<&RawValue> {
    if input.is_empty() || input.len() > MAXIMUM {
        return Err(Fault::Invalid);
    }
    let root: &RawValue = decode(input)?;
    validate(root, 0)?;
    Ok(root)
}
fn append_member(
    input: &str,
    object: &RawValue,
    members: Vec<(String, Value)>,
) -> Result<(Range<usize>, String)> {
    let fields = decode::<Object<'_>>(object.get())?;
    let point = match fields.0.last() {
        Some((_, value)) => span(input, value)?.end,
        None => span(input, object)?.end - 1,
    };
    let mut text = String::new();
    for (index, (key, value)) in members.into_iter().enumerate() {
        if !fields.0.is_empty() || index > 0 {
            text.push(',');
        }
        text.push_str(&encoded(&Value::String(key))?);
        text.push(':');
        text.push_str(&encoded(&value)?);
    }
    Ok((point..point, text))
}

/// One independently owned matcher group per event; never a whole provider file.
#[derive(Clone, Debug, Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Entry {
    pub event: String,
    pub group: Value,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub created_event: bool,
    /// The `hooks` object holding this event was absent before lazysh added it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub created_hooks: bool,
}
fn entry<'a>(entries: &'a [Entry], event: &str) -> Option<&'a Entry> {
    entries.iter().find(|entry| entry.event == event)
}
/// Own one named provider block. Foreign blocks remain raw values and are never claimed.
pub(super) fn rewrite_named(input: &str, previous: &[Entry], desired: &[Entry]) -> Result<String> {
    let root = document(input)?;
    let fields: Object<'_> = decode(root.get())?;
    if previous.len() > 1
        || desired.len() > 1
        || previous
            .iter()
            .chain(desired)
            .any(|entry| entry.event != "lazysh" || !entry.group.is_object())
    {
        return Err(Fault::Invalid);
    }
    let current = fields
        .0
        .iter()
        .find(|(key, _)| key == "lazysh")
        .map(|(_, value)| *value);
    match (previous.first(), current) {
        (Some(old), Some(value)) if decode::<Value>(value.get())? == old.group => {}
        (Some(_), _) => return Err(Fault::Stale),
        (None, Some(_)) if !desired.is_empty() => return Err(Fault::Conflict),
        (None, _) => {}
    }
    if previous == desired {
        return Ok(input.into());
    }
    let mut members = Vec::new();
    for (key, value) in fields.0 {
        if key == "lazysh" {
            if let Some(next) = desired.first() {
                members.push(format!(
                    "{}:{}",
                    encoded(&Value::String(key))?,
                    encoded(&next.group)?
                ));
            } else if previous.is_empty() {
                members.push(format!("{}:{}", encoded(&Value::String(key))?, value.get()));
            }
        } else {
            members.push(format!("{}:{}", encoded(&Value::String(key))?, value.get()));
        }
    }
    if current.is_none() {
        if let Some(next) = desired.first() {
            members.push(format!("\"lazysh\":{}", encoded(&next.group)?));
        }
    }
    let output = format!("{{{}}}\n", members.join(","));
    document(&output)?;
    Ok(output)
}

pub(super) fn rewrite(input: &str, previous: &[Entry], desired: &[Entry]) -> Result<String> {
    rewrite_map(input, previous, desired, false)
}
pub(super) fn rewrite_standalone(
    input: &str,
    previous: &[Entry],
    desired: &[Entry],
) -> Result<String> {
    rewrite_map(input, previous, desired, true)
}
fn event_map(root: &RawValue, standalone: bool) -> Result<Option<&RawValue>> {
    let fields: Object<'_> = decode(root.get())?;
    if standalone {
        // A settings envelope must never be mistaken for a standalone event map.
        for (_, value) in &fields.0 {
            let _: Vec<&RawValue> = decode(value.get())?;
        }
        Ok(Some(root))
    } else {
        Ok(fields
            .0
            .into_iter()
            .find(|(key, _)| key == "hooks")
            .map(|(_, value)| value))
    }
}
/// An absent event is ours only if this plan creates it, or the previous receipt proved it.
pub(super) fn mark_created_events(
    input: &str,
    previous: &[Entry],
    desired: &mut [Entry],
) -> Result<()> {
    let events = event_map(document(input)?, false)?
        .map(|hooks| decode::<Object<'_>>(hooks.get()))
        .transpose()?;
    for entry in desired {
        entry.created_event = previous
            .iter()
            .any(|old| old.event == entry.event && old.created_event)
            || !events
                .as_ref()
                .is_some_and(|events| events.0.iter().any(|(key, _)| key == &entry.event));
        entry.created_hooks = events.is_none() || previous.iter().any(|old| old.created_hooks);
    }
    Ok(())
}

fn rewrite_map(
    input: &str,
    previous: &[Entry],
    desired: &[Entry],
    standalone: bool,
) -> Result<String> {
    let root = document(input)?;
    for entries in [previous, desired] {
        let mut seen = BTreeSet::new();
        if entries
            .iter()
            .any(|entry| !seen.insert(&entry.event) || !entry.group.is_object())
        {
            return Err(Fault::Invalid);
        }
    }
    let hooks = event_map(root, standalone)?;
    let Some(hooks) = hooks else {
        if !previous.is_empty() {
            return Err(Fault::Stale);
        }
        if desired.is_empty() {
            return Ok(input.into());
        }
        let value: serde_json::Map<String, Value> = desired
            .iter()
            .map(|entry| (entry.event.clone(), Value::Array(vec![entry.group.clone()])))
            .collect();
        let (range, text) =
            append_member(input, root, vec![("hooks".into(), Value::Object(value))])?;
        let mut output = input.to_owned();
        output.replace_range(range, &text);
        document(&output)?;
        return Ok(output);
    };
    let events: Object<'_> = decode(hooks.get())?;
    let names: BTreeSet<_> = previous
        .iter()
        .chain(desired)
        .map(|entry| entry.event.as_str())
        .collect();
    let mut changes = Vec::new();
    let mut new_events = Vec::new();
    let mut empty_events = Vec::new();
    for name in names {
        let before = entry(previous, name);
        let old = before.map(|entry| &entry.group);
        let new = entry(desired, name).map(|entry| &entry.group);
        let array = events
            .0
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| *value);
        let Some(array) = array else {
            if old.is_some() {
                return Err(Fault::Stale);
            }
            if let Some(new) = new {
                new_events.push((name.to_owned(), Value::Array(vec![new.clone()])));
            }
            continue;
        };
        let groups: Vec<&RawValue> = decode(array.get())?;
        let values: Vec<Value> = groups
            .iter()
            .map(|group| decode(group.get()))
            .collect::<Result<_>>()?;
        let owned: Vec<usize> = values
            .iter()
            .enumerate()
            .filter_map(|(index, group)| old.filter(|old| *old == group).map(|_| index))
            .collect();
        if old.is_some() && owned.len() != 1 {
            return Err(Fault::Stale);
        }
        let index = owned.first().copied();
        if new.is_some_and(|new| {
            values
                .iter()
                .enumerate()
                .any(|(position, value)| Some(position) != index && value == new)
        }) {
            return Err(Fault::Conflict);
        }
        // Installing also retires lazysh's own groups for another companion path; foreign groups stay as they are.
        let mut removed = new.map_or_else(Vec::new, |new| legacy_twins(&values, new, index));
        if let (Some(index), None) = (index, new) {
            removed.push(index);
            if !standalone && groups.len() == 1 && before.is_some_and(|entry| entry.created_event) {
                empty_events.push(name);
            }
        }
        removed.sort_unstable();
        if !removed.is_empty() {
            let spans = groups
                .iter()
                .map(|value| span(input, value))
                .collect::<Result<Vec<_>>>()?;
            changes.extend(
                removals(&spans, &removed)
                    .into_iter()
                    .map(|range| (range, String::new())),
            );
        }
        match (index, new) {
            (Some(index), Some(new)) if Some(new) != old => {
                changes.push((span(input, groups[index])?, encoded(new)?));
            }
            (None, Some(new)) => {
                let (point, separator) = match groups.last() {
                    Some(last) => (
                        span(input, last)?.end,
                        if removed.len() == groups.len() {
                            ""
                        } else {
                            ","
                        },
                    ),
                    None => (span(input, array)?.end - 1, ""),
                };
                changes.push((point..point, format!("{separator}{}", encoded(new)?)));
            }
            _ => {}
        }
    }
    if !new_events.is_empty() {
        changes.push(append_member(input, hooks, new_events)?);
    }
    changes.sort_by_key(|change| std::cmp::Reverse(change.0.start));
    let mut output = input.to_owned();
    for (range, text) in changes {
        output.replace_range(range, &text);
    }
    if !empty_events.is_empty() {
        prune_empty(&mut output, false, &empty_events)?;
    }
    if desired.is_empty() && previous.iter().any(|entry| entry.created_hooks) {
        prune_empty(&mut output, true, &["hooks"])?;
    }
    document(&output)?;
    Ok(output)
}

/// Delete the named members that are empty, from the document itself or from its `hooks` object.
fn prune_empty(input: &mut String, in_root: bool, names: &[&str]) -> Result<()> {
    let root = document(input)?;
    let object = if in_root {
        root
    } else {
        event_map(root, false)?.ok_or(Fault::Invalid)?
    };
    let mut preceding = span(input, object)?.start + 1;
    let mut spans = Vec::new();
    let mut removed = Vec::new();
    for (key, raw) in decode::<Object<'_>>(object.get())?.0 {
        let value = span(input, raw)?;
        let start = preceding
            + input[preceding..value.start]
                .find('"')
                .ok_or(Fault::Invalid)?;
        let empty = match decode::<Value>(raw.get())? {
            Value::Array(items) => items.is_empty(),
            Value::Object(members) => members.is_empty(),
            _ => false,
        };
        if names.contains(&key.as_str()) && empty {
            removed.push(spans.len());
        }
        spans.push(start..value.end);
        preceding = value.end;
    }
    for range in removals(&spans, &removed).into_iter().rev() {
        input.replace_range(range, "");
    }
    Ok(())
}

/// Delete the selected spans and one separator per item in a JSON array or object.
fn removals(spans: &[Range<usize>], removed: &[usize]) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    let mut at = 0;
    while at < removed.len() {
        let first = removed[at];
        let mut last = first;
        while removed.get(at + 1) == Some(&(last + 1)) {
            at += 1;
            last += 1;
        }
        at += 1;
        ranges.push(if last + 1 < spans.len() {
            spans[first].start..spans[last + 1].start
        } else if first > 0 {
            spans[first - 1].end..spans[last].end
        } else {
            spans[first].start..spans[last].end
        });
    }
    ranges
}
fn command_pointer(group: &Value) -> Option<&'static str> {
    ["/hooks/0/command", "/command"]
        .into_iter()
        .find(|pointer| group.pointer(pointer).is_some_and(Value::is_string))
}
/// Whether `group` is `new` with a different lazysh executable: the printed fragment's bare `lazysh-agent` or any
/// other path of it. Every other field must be equal, so a hook that merely mentions lazysh is never claimed.
fn is_legacy_twin(group: &Value, new: &Value) -> bool {
    let Some(pointer) = command_pointer(new) else {
        return false;
    };
    let (Some(theirs), Some(ours)) = (
        group.pointer(pointer).and_then(Value::as_str),
        new.pointer(pointer).and_then(Value::as_str),
    ) else {
        return false;
    };
    let Some((_, agent)) = ours.rsplit_once(" ingest --agent ") else {
        return false;
    };
    let Some(executable) = theirs.strip_suffix(&format!(" ingest --agent {agent}")) else {
        return false;
    };
    let executable = executable.trim_matches('\'');
    let mut twin = group.clone();
    if let Some(command) = twin.pointer_mut(pointer) {
        *command = ours.into();
    }
    theirs != ours
        && !executable.contains('\'')
        && (executable == "lazysh-agent" || executable.ends_with("/lazysh-agent"))
        && twin == *new
}
fn legacy_twins(values: &[Value], new: &Value, owned: Option<usize>) -> Vec<usize> {
    (0..values.len())
        .filter(|index| Some(*index) != owned && is_legacy_twin(&values[*index], new))
        .collect()
}
/// The commands of lazysh's own groups for another companion path that installing would retire, by event.
pub(super) fn legacy(
    input: &str,
    entries: &[Entry],
    standalone: bool,
) -> Result<Vec<(String, String)>> {
    let root = document(input)?;
    let Some(hooks) = event_map(root, standalone)? else {
        return Ok(Vec::new());
    };
    let hooks: Object<'_> = decode(hooks.get())?;
    let mut found = Vec::new();
    for entry in entries {
        let Some((_, groups)) = hooks.0.iter().find(|(key, _)| key == &entry.event) else {
            continue;
        };
        let values = decode::<Vec<&RawValue>>(groups.get())?
            .into_iter()
            .map(|group| decode::<Value>(group.get()))
            .collect::<Result<Vec<_>>>()?;
        for index in legacy_twins(&values, &entry.group, None) {
            if let Some(command) =
                command_pointer(&values[index]).and_then(|p| values[index].pointer(p))
            {
                found.push((
                    entry.event.clone(),
                    command.as_str().unwrap_or_default().to_owned(),
                ));
            }
        }
    }
    Ok(found)
}

pub(super) fn counts(input: &str, entries: &[Entry], standalone: bool) -> Result<Vec<usize>> {
    let root = document(input)?;
    let Some(hooks) = event_map(root, standalone)? else {
        return Ok(vec![0; entries.len()]);
    };
    let hooks: Object<'_> = decode(hooks.get())?;
    entries
        .iter()
        .map(|entry| {
            let Some((_, groups)) = hooks.0.iter().find(|(key, _)| key == &entry.event) else {
                return Ok(0);
            };
            let groups: Vec<&RawValue> = decode(groups.get())?;
            let mut count = 0;
            for group in groups {
                count += usize::from(decode::<Value>(group.get())? == entry.group);
            }
            Ok(count)
        })
        .collect()
}

/// Cursor requires its existing integer version 1, or explicit initialization on install.
/// Preserve the field on uninstall; it is shared provider schema, not an owned hook.
pub(super) fn cursor_document(input: &str, insert_missing: bool) -> Result<String> {
    let root = document(input)?;
    let fields: Object<'_> = decode(root.get())?;
    if let Some((_, version)) = fields.0.iter().find(|(key, _)| key == "version") {
        return if decode::<Value>(version.get())?.as_u64() == Some(1) {
            Ok(input.into())
        } else {
            Err(Fault::Invalid)
        };
    }
    if !insert_missing {
        return Err(Fault::Invalid);
    }
    let (range, text) = append_member(input, root, vec![("version".into(), Value::from(1))])?;
    let mut output = input.to_owned();
    output.replace_range(range, &text);
    document(&output)?;
    Ok(output)
}
