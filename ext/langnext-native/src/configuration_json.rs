//! Strict JSON reading shared by configuration payloads, history files and sync heads.
//!
//! Rejects duplicate member names at any depth, prototype keys, unsafe numbers and
//! excessive nesting before anything is converted to an ordinary JS object.

use std::fmt;

use nsh_core::prelude::*;
use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde_json::Value;

/// Largest JSON text accepted before parsing.
pub const MAX_STRICT_JSON_BYTES: usize = 3 * 1024 * 1024;
/// Tree depth accepted while validating (root is level one).
pub const MAX_STRICT_JSON_DEPTH: usize = 32;
/// Largest integer representable exactly by a JavaScript number.
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

struct RootSeed {
    depth: usize,
}

impl<'de> DeserializeSeed<'de> for RootSeed {
    type Value = Value;

    fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> Result<Value, D::Error> {
        deserializer.deserialize_any(StrictVisitor { depth: self.depth })
    }
}

struct StrictVisitor {
    depth: usize,
}

fn forbidden_key(key: &str) -> bool {
    matches!(key, "__proto__" | "constructor" | "prototype")
}

impl<'de> Visitor<'de> for StrictVisitor {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a strict JSON value")
    }

    fn visit_bool<E: de::Error>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_i64<E: de::Error>(self, value: i64) -> Result<Value, E> {
        if !(-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&value) {
            return Err(E::custom("unsafe_number"));
        }
        Ok(Value::from(value))
    }

    fn visit_u64<E: de::Error>(self, value: u64) -> Result<Value, E> {
        if value > MAX_SAFE_INTEGER as u64 {
            return Err(E::custom("unsafe_number"));
        }
        Ok(Value::from(value))
    }

    fn visit_f64<E: de::Error>(self, value: f64) -> Result<Value, E> {
        if !value.is_finite() || value.abs() > MAX_SAFE_INTEGER as f64 {
            return Err(E::custom("unsafe_number"));
        }
        serde_json::Number::from_f64(value)
            .map(Value::Number)
            .ok_or_else(|| E::custom("unsafe_number"))
    }

    fn visit_str<E: de::Error>(self, value: &str) -> Result<Value, E> {
        Ok(Value::String(value.to_owned()))
    }

    fn visit_string<E: de::Error>(self, value: String) -> Result<Value, E> {
        Ok(Value::String(value))
    }

    fn visit_unit<E: de::Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_none<E: de::Error>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut sequence: A) -> Result<Value, A::Error> {
        if self.depth > MAX_STRICT_JSON_DEPTH {
            return Err(de::Error::custom("json_too_deep"));
        }
        let mut items = Vec::new();
        while let Some(item) = sequence.next_element_seed(RootSeed {
            depth: self.depth + 1,
        })? {
            items.push(item);
        }
        Ok(Value::Array(items))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        if self.depth > MAX_STRICT_JSON_DEPTH {
            return Err(de::Error::custom("json_too_deep"));
        }
        let mut object = serde_json::Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if forbidden_key(&key) {
                return Err(de::Error::custom("prototype_key"));
            }
            if object.contains_key(&key) {
                return Err(de::Error::custom("duplicate_key"));
            }
            let value = map.next_value_seed(RootSeed {
                depth: self.depth + 1,
            })?;
            object.insert(key, value);
        }
        Ok(Value::Object(object))
    }
}

fn classify_json_error(message: &str) -> String {
    if message.contains("duplicate_key") {
        "duplicate_json_key".to_owned()
    } else if message.contains("json_too_deep") {
        "json_too_deep".to_owned()
    } else if message.contains("unsafe_number") {
        "unsafe_json_number".to_owned()
    } else if message.contains("prototype_key") {
        "prototype_key".to_owned()
    } else {
        "malformed_json".to_owned()
    }
}

/// Native strict JSON validation shared by configuration, history and sync payloads.
#[module]
pub struct ConfigurationJsonNative;

#[module]
impl ConfigurationJsonNative {
    /// Validates JSON text without returning any value or echo of its content.
    pub fn validate_strict_json(text: String) -> Result<(), String> {
        if text.len() > MAX_STRICT_JSON_BYTES {
            return Err("oversized".to_owned());
        }
        let mut deserializer = serde_json::Deserializer::from_str(&text);
        RootSeed { depth: 1 }
            .deserialize(&mut deserializer)
            .map_err(|error| classify_json_error(&error.to_string()))?;
        deserializer
            .end()
            .map_err(|error| classify_json_error(&error.to_string()))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(text: &str) -> String {
        ConfigurationJsonNative::validate_strict_json(text.to_owned()).unwrap_err()
    }

    #[test]
    fn accepts_ordinary_nested_configuration_json() {
        let text = r#"{"format":"langnext.config","version":1,"configuration":{"models":{"items":[{"capabilities":{"text":true}}]}}}"#;
        assert_eq!(
            ConfigurationJsonNative::validate_strict_json(text.to_owned()),
            Ok(())
        );
    }

    #[test]
    fn rejects_duplicate_member_names_at_any_depth() {
        assert_eq!(code(r#"{"a":1,"a":2}"#), "duplicate_json_key");
        assert_eq!(
            code(r#"{"configuration":{"models":{"providers":[{"id":"a","id":"b"}]}}}"#),
            "duplicate_json_key"
        );
        assert_eq!(
            code(r#"{"items":[{"engine":{"modelIds":["m"],"modelIds":["n"]}}]}"#),
            "duplicate_json_key"
        );
    }

    #[test]
    fn enforces_depth_and_rejects_prototype_keys_and_unsafe_numbers() {
        let allowed = format!("{}0{}", "[".repeat(32), "]".repeat(32));
        assert_eq!(
            ConfigurationJsonNative::validate_strict_json(allowed),
            Ok(())
        );
        let too_deep = format!("{}0{}", "[".repeat(33), "]".repeat(33));
        assert_eq!(
            ConfigurationJsonNative::validate_strict_json(too_deep).unwrap_err(),
            "json_too_deep"
        );
        assert_eq!(code(r#"{"__proto__":{"polluted":true}}"#), "prototype_key");
        assert_eq!(code(r#"{"a":{"constructor":1}}"#), "prototype_key");
        assert_eq!(code(r#"{"n":9007199254740992}"#), "unsafe_json_number");
        assert_eq!(code(r#"{"n":-9007199254740992}"#), "unsafe_json_number");
        assert_eq!(code(r#"{"n":1e300}"#), "unsafe_json_number");
    }

    #[test]
    fn rejects_trailing_data_and_non_json_text() {
        assert_eq!(code(r#"{"a":1} {"b":2}"#), "malformed_json");
        assert_eq!(code(r#"{"a":"#), "malformed_json");
        assert_eq!(code("not json"), "malformed_json");
        let oversized = "x".repeat(MAX_STRICT_JSON_BYTES + 1);
        assert_eq!(
            ConfigurationJsonNative::validate_strict_json(oversized).unwrap_err(),
            "oversized"
        );
    }
}
