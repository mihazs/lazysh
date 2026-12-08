//! Bounded schema and answer validation for ACP form elicitation.
use serde_json::{Map, Value};
const MAX_FORM: usize = 16 * 1024;
const MAX_FIELDS: usize = 32;
const MAX_TEXT: usize = 4096;

#[derive(Debug)]
enum Field {
    Text {
        min: usize,
        max: usize,
        choices: Option<Vec<String>>,
        pattern: Option<regex::Regex>,
        format: Option<String>,
    },
    Multi {
        min: usize,
        max: usize,
        choices: Vec<String>,
    },
    Boolean,
    Integer {
        min: Option<i64>,
        max: Option<i64>,
    },
    Number {
        min: Option<f64>,
        max: Option<f64>,
    },
}
#[derive(Debug)]
pub struct AcpForm {
    fields: Map<String, Value>,
    required: Vec<String>,
}

pub fn bounded_text(value: &Value, max: usize) -> Option<&str> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control))
}
fn keys(map: &Map<String, Value>, allowed: &[&str]) -> bool {
    map.keys().all(|key| allowed.contains(&key.as_str()))
}
fn bound(value: Option<&Value>) -> Option<Option<usize>> {
    match value {
        None | Some(Value::Null) => Some(None),
        Some(v) => usize::try_from(v.as_u64()?)
            .ok()
            .filter(|n| *n <= MAX_TEXT)
            .map(Some),
    }
}
fn range<T: Copy + PartialOrd>(
    map: &Map<String, Value>,
    parse: impl Fn(&Value) -> Option<T>,
) -> Option<(Option<T>, Option<T>)> {
    let read = |v: Option<&Value>| match v {
        None | Some(Value::Null) => Some(None),
        Some(v) => parse(v).map(Some),
    };
    let (min, max) = (read(map.get("minimum"))?, read(map.get("maximum"))?);
    if min.zip(max).is_some_and(|(a, b)| a > b) {
        return None;
    }
    Some((min, max))
}
fn choices(value: &Value, titled: bool) -> Option<Vec<String>> {
    let values = value
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 64)?;
    let mut result = Vec::new();
    for value in values {
        let raw = if titled {
            let option = value.as_object()?;
            if !keys(option, &["const", "title", "description", "_meta"]) {
                return None;
            }
            bounded_text(option.get("title")?, 1000)?;
            if let Some(description) = option.get("description").filter(|v| !v.is_null()) {
                bounded_text(description, 1000)?;
            }
            option.get("const")?
        } else {
            value
        };
        let choice = bounded_text(raw, MAX_TEXT)?.to_owned();
        if result.contains(&choice) {
            return None;
        }
        result.push(choice);
    }
    Some(result)
}
// Accept only an ASCII subset whose matching semantics are shared by ECMAScript
// and Rust's linear-time engine. Other patterns remain unsupported.
fn bounded_pattern(pattern: &str) -> Option<regex::Regex> {
    if pattern.len() > 256
        || !pattern.is_ascii()
        || pattern.contains("(?")
        || pattern.contains("&&")
        || pattern.contains("--")
        || pattern.contains("~~")
    {
        return None;
    }
    let mut in_class = false;
    let mut prior_quantifier = false;
    for byte in pattern.bytes() {
        let quantifier = !in_class && matches!(byte, b'*' | b'+' | b'?');
        if quantifier && prior_quantifier {
            return None;
        }
        prior_quantifier = quantifier;
        match byte {
            b'[' if !in_class => in_class = true,
            b']' if in_class => in_class = false,
            b'.' if in_class => {}
            b'^' if in_class => return None,
            b'\\' | b'.' | b'[' | b']' | b'{' | b'}' | 0..=31 | 127 => return None,
            _ => {}
        }
    }
    if in_class {
        return None;
    }
    regex::RegexBuilder::new(pattern)
        .size_limit(64 * 1024)
        .dfa_size_limit(64 * 1024)
        .build()
        .ok()
}
fn valid_email(value: &str) -> bool {
    let Some((local, domain)) = value.split_once('@') else {
        return false;
    };
    if value.len() > 254
        || local.is_empty()
        || local.len() > 64
        || domain.len() > 253
        || domain.is_empty()
        || local.starts_with('.')
        || local.ends_with('.')
        || local.contains("..")
    {
        return false;
    }
    let allowed = |b: u8| b.is_ascii_alphanumeric() || b"!#$%&'*+-/=?^_`{|}~.".contains(&b);
    local.bytes().all(allowed)
        && domain.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}
fn valid_uri(value: &str) -> bool {
    let bytes = value.as_bytes();
    if !value.split_once("://").is_some_and(|(scheme, _)| {
        scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
    }) || !bytes.is_ascii()
        || value.contains(['[', ']'])
        || value.matches('#').count() > 1
    {
        return false;
    }
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'%' {
            if i + 2 >= bytes.len()
                || !bytes[i + 1].is_ascii_hexdigit()
                || !bytes[i + 2].is_ascii_hexdigit()
            {
                return false;
            }
            i += 3;
        } else {
            if !(b.is_ascii_alphanumeric() || b"-._~:/?#[]@!$&'()*+,;=".contains(&b)) {
                return false;
            }
            i += 1;
        }
    }
    url::Url::parse(value).is_ok()
}
fn valid_date(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, byte)| i == 4 || i == 7 || byte.is_ascii_digit())
        && chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()
}
fn valid_datetime(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() < 20
        || !value.is_ascii()
        || !valid_date(&value[..10])
        || !matches!(b[10], b'T' | b't')
        || b[13] != b':'
        || b[16] != b':'
    {
        return false;
    }
    if ![11, 12, 14, 15, 17, 18]
        .iter()
        .all(|i| b[*i].is_ascii_digit())
        || &b[17..19] == b"60"
    {
        return false;
    }
    chrono::DateTime::parse_from_rfc3339(value).is_ok()
}
fn valid_format(format: &str, value: &str) -> bool {
    match format {
        "email" => valid_email(value),
        "uri" => valid_uri(value),
        "date" => valid_date(value),
        "date-time" => valid_datetime(value),
        _ => false,
    }
}

fn field(value: &Value) -> Option<Field> {
    let map = value.as_object()?;
    let common = ["type", "title", "description", "default", "_meta"];
    for key in ["title", "description"] {
        if let Some(v) = map.get(key).filter(|v| !v.is_null()) {
            bounded_text(v, 1000)?;
        }
    }
    let kind = map.get("type")?.as_str()?;
    match kind {
        "string" => {
            let allowed = [
                common.as_slice(),
                &[
                    "minLength",
                    "maxLength",
                    "enum",
                    "oneOf",
                    "pattern",
                    "format",
                ],
            ]
            .concat();
            if !keys(map, &allowed) {
                return None;
            }
            let min = bound(map.get("minLength"))?.unwrap_or(0);
            let max = bound(map.get("maxLength"))?.unwrap_or(MAX_TEXT);
            if min > max {
                return None;
            }
            let plain = map.get("enum").filter(|v| !v.is_null());
            let titled = map.get("oneOf").filter(|v| !v.is_null());
            if plain.is_some() && titled.is_some() {
                return None;
            }
            let choices = match plain.or(titled) {
                None => None,
                Some(value) => Some(choices(value, titled.is_some())?),
            };
            let pattern = match map.get("pattern") {
                None | Some(Value::Null) => None,
                Some(value) => Some(bounded_pattern(value.as_str()?)?),
            };
            let format = match map.get("format") {
                None | Some(Value::Null) => None,
                Some(value) => {
                    let value = value.as_str()?;
                    if !matches!(value, "date" | "date-time" | "email" | "uri") {
                        return None;
                    }
                    Some(value.to_owned())
                }
            };
            Some(Field::Text {
                min,
                max,
                choices,
                pattern,
                format,
            })
        }
        "array" => {
            let allowed = [common.as_slice(), &["items", "minItems", "maxItems"]].concat();
            if !keys(map, &allowed) {
                return None;
            }
            let items = map.get("items")?.as_object()?;
            let choices = if items.get("type").and_then(Value::as_str) == Some("string")
                && keys(items, &["type", "enum", "_meta"])
            {
                choices(items.get("enum")?, false)?
            } else if !items.contains_key("type") && keys(items, &["anyOf", "_meta"]) {
                choices(items.get("anyOf")?, true)?
            } else {
                return None;
            };
            let min = bound(map.get("minItems"))?.unwrap_or(0);
            let max = bound(map.get("maxItems"))?.unwrap_or(64);
            if min > max || min > choices.len() {
                return None;
            }
            Some(Field::Multi { min, max, choices })
        }
        "boolean" if keys(map, &common) => Some(Field::Boolean),
        "integer" | "number" => {
            let allowed = [common.as_slice(), &["minimum", "maximum"]].concat();
            if !keys(map, &allowed) {
                return None;
            }
            if kind == "integer" {
                let (min, max) = range(map, Value::as_i64)?;
                Some(Field::Integer { min, max })
            } else {
                let (min, max) = range(map, |v| v.as_f64().filter(|n| n.is_finite()))?;
                Some(Field::Number { min, max })
            }
        }
        _ => None,
    }
}
fn matches_field(field: &Field, value: &Value) -> bool {
    match field {
        Field::Text {
            min,
            max,
            choices,
            pattern,
            format,
        } => value.as_str().is_some_and(|s| {
            s.len() <= MAX_TEXT
                && s.chars().count() >= *min
                && s.chars().count() <= *max
                && choices.as_ref().is_none_or(|c| c.iter().any(|x| x == s))
                && pattern.as_ref().is_none_or(|pattern| pattern.is_match(s))
                && format.as_ref().is_none_or(|format| valid_format(format, s))
        }),
        Field::Multi { min, max, choices } => value.as_array().is_some_and(|values| {
            values.len() >= *min
                && values.len() <= *max
                && values.len() <= 64
                && values.iter().enumerate().all(|(index, value)| {
                    value.as_str().is_some_and(|choice| {
                        choices.iter().any(|allowed| allowed == choice)
                            && !values[..index]
                                .iter()
                                .any(|earlier| earlier.as_str() == Some(choice))
                    })
                })
        }),
        Field::Boolean => value.is_boolean(),
        Field::Integer { min, max } => value
            .as_i64()
            .is_some_and(|n| min.is_none_or(|m| n >= m) && max.is_none_or(|m| n <= m)),
        Field::Number { min, max } => value.as_f64().is_some_and(|n| {
            n.is_finite() && min.is_none_or(|m| n >= m) && max.is_none_or(|m| n <= m)
        }),
    }
}
impl AcpForm {
    pub fn parse(value: &Value) -> Option<Self> {
        if serde_json::to_vec(value).ok()?.len() > MAX_FORM {
            return None;
        }
        let map = value.as_object()?;
        if !keys(
            map,
            &[
                "type",
                "properties",
                "required",
                "title",
                "description",
                "_meta",
            ],
        ) || map
            .get("type")
            .is_some_and(|v| v.as_str() != Some("object"))
        {
            return None;
        }
        for key in ["title", "description"] {
            if let Some(v) = map.get(key).filter(|v| !v.is_null()) {
                bounded_text(v, 1000)?;
            }
        }
        let fields = map.get("properties")?.as_object()?.clone();
        if fields.len() > MAX_FIELDS {
            return None;
        }
        for (name, definition) in &fields {
            bounded_text(&Value::String(name.clone()), 200)?;
            let parsed = field(definition)?;
            if let Some(default) = definition.get("default").filter(|v| !v.is_null()) {
                if !matches_field(&parsed, default) {
                    return None;
                }
            }
        }
        let mut required = Vec::new();
        if let Some(v) = map.get("required").filter(|v| !v.is_null()) {
            for item in v.as_array()? {
                let name = bounded_text(item, 200)?.to_owned();
                if !fields.contains_key(&name) || required.contains(&name) {
                    return None;
                }
                required.push(name);
            }
        }
        Some(Self { fields, required })
    }
    pub fn validate(&self, content: &Value) -> bool {
        let Some(values) = content.as_object() else {
            return false;
        };
        if serde_json::to_vec(content)
            .ok()
            .is_none_or(|v| v.len() > MAX_FORM)
            || self.required.iter().any(|key| !values.contains_key(key))
        {
            return false;
        }
        values.iter().all(|(name, value)| {
            self.fields
                .get(name)
                .and_then(field)
                .is_some_and(|f| matches_field(&f, value))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn multiselect_validates_plain_and_titled_choices_and_counts() {
        for items in [
            json!({"type":"string","enum":["a","b","c"]}),
            json!({"anyOf":[{"const":"a","title":"Alpha"},{"const":"b","title":"Beta"},{"const":"c","title":"Gamma"}]}),
        ] {
            let schema = json!({"type":"object","properties":{"picks":{"type":"array","items":items,"minItems":1,"maxItems":2,"default":["a"]}},"required":["picks"]});
            let form = AcpForm::parse(&schema).unwrap();
            assert!(form.validate(&json!({"picks":["a","b"]})));
            for answer in [
                json!({"picks":[]}),
                json!({"picks":["a","b","c"]}),
                json!({"picks":["Alpha"]}),
                json!({"picks":["a","a"]}),
                json!({"picks":"a"}),
            ] {
                assert!(!form.validate(&answer));
            }
        }
    }

    #[test]
    fn multiselect_rejects_malformed_options_bounds_and_defaults() {
        for definition in [
            json!({"type":"array","items":{"type":"string","enum":["a","a"]}}),
            json!({"type":"array","items":{"type":"string","enum":["a"]},"minItems":2,"maxItems":1}),
            json!({"type":"array","items":{"anyOf":[{"const":"a"}]}}),
            json!({"type":"array","items":{"type":"string","enum":["a"]},"default":["b"]}),
            json!({"type":"array","items":{"type":"integer","enum":[1]}}),
            json!({"type":"array","items":{"anyOf":[{"const":"a","title":"A"},{"const":"a","title":"Again"}]}}),
            json!({"type":"array","items":{"type":"string","enum":["a"]},"default":["a","a"]}),
            json!({"type":"array","items":{"type":"string","enum":["a"]},"minItems":2}),
        ] {
            assert!(AcpForm::parse(&json!({"properties":{"picks":definition}})).is_none());
        }
    }

    #[test]
    fn validates_documented_string_formats_and_bounded_patterns() {
        for (format, valid, invalid) in [
            ("date", "2024-02-29", "2023-02-29"),
            ("date-time", "2024-02-29T12:34:56Z", "2024-02-30T12:34:56Z"),
            ("email", "user.name@example.com", "user..name@example.com"),
            ("uri", "https://example.com/path", "https://example.com/%zz"),
        ] {
            let schema = json!({"properties":{"value":{"type":"string","format":format}},"required":["value"]});
            let form = AcpForm::parse(&schema).unwrap();
            assert!(form.validate(&json!({"value":valid})), "{format}");
            assert!(!form.validate(&json!({"value":invalid})), "{format}");
        }
        for (format, invalid) in [
            ("date", "+001-02-01"),
            ("date-time", "2024-01-01 12:00:00Z"),
            ("date-time", "2024-01-01T12:00:60Z"),
            ("date-time", "2024-01-01T12:00:00+24:00"),
            ("date-time", "2024-01-01T12:00:00+00:60"),
            ("email", "a@-example.com"),
            ("uri", "https:/example.com"),
            ("uri", "https://example.com/a[b]"),
        ] {
            let form =
                AcpForm::parse(&json!({"properties":{"value":{"type":"string","format":format}}}))
                    .unwrap();
            assert!(
                !form.validate(&json!({"value":invalid})),
                "{format}: {invalid}"
            );
        }
        let schema = json!({"properties":{"value":{"type":"string","pattern":"^[A-Za-z0-9_-]+$"}},"required":["value"]});
        let form = AcpForm::parse(&schema).unwrap();
        assert!(form.validate(&json!({"value":"safe_12"})));
        assert!(!form.validate(&json!({"value":"unsafe space"})));
        let unanchored =
            AcpForm::parse(&json!({"properties":{"value":{"type":"string","pattern":"ab"}}}))
                .unwrap();
        assert!(unanchored.validate(&json!({"value":"xaby"})));
        assert!(!unanchored.validate(&json!({"value":"xy"})));
        let nested = AcpForm::parse(
            &json!({"properties":{"value":{"type":"string","pattern":"^([a]+)+$"}}}),
        )
        .unwrap();
        assert!(!nested.validate(&json!({"value":format!("{}b", "a".repeat(4095))})));
        for pattern in [
            "(?=a)",
            "\\d+",
            ".*",
            "[^x]",
            "a++",
            "a{2}",
            &"a".repeat(257),
        ] {
            assert!(AcpForm::parse(
                &json!({"properties":{"value":{"type":"string","pattern":pattern}}})
            )
            .is_none());
        }
    }

    #[test]
    fn validates_required_enum_and_rejects_unsupported_constraints() {
        let schema = json!({"type":"object","properties":{"choice":{"type":"string","oneOf":[{"const":"a","title":"Alpha"},{"const":"b","title":"Beta"}]}},"required":["choice"]});
        let form = AcpForm::parse(&schema).unwrap();
        assert!(form.validate(&json!({"choice":"b"})));
        for answer in [
            json!({}),
            json!({"choice":"Beta"}),
            json!({"choice":"a","extra":1}),
        ] {
            assert!(!form.validate(&answer));
        }
        assert!(AcpForm::parse(&json!({"type":4,"properties":{}})).is_none());
        assert!(
            AcpForm::parse(&json!({"properties":{"x":{"type":"string","pattern":"(?=a)"}}}))
                .is_none()
        );
    }
}
