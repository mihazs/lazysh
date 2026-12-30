use serde_json::Value;

/// The text of each user message a conversation page shows.
pub fn user_prompts(page: &Value) -> Vec<Value> {
    page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] == "user")
        .map(|message| message["blocks"][0]["text"].clone())
        .collect()
}
