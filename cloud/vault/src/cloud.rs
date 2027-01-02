use serde_json::Value;
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum CloudError {
    /// No answer. The server may or may not have done what was asked.
    #[error("no answer from the server")]
    NoAnswer,
    #[error("sign in again to resume")]
    SignedOut,
    #[error("this device is not on the account")]
    NotAllowed,
    #[error("the account's storage is full")]
    Full,
    /// Something of the account could not be put right after a restore. A person at the service has to look.
    #[error("the account is closed until it was looked at; what is here is kept")]
    Closed,
    /// More steps in a day than a person makes.
    #[error("too many changes of the account today; try again tomorrow")]
    TooOften,
    #[error("the server refused: {0}")]
    Refused(String),
}

pub trait Cloud {
    fn call(&mut self, function: &str, arguments: Value) -> Result<Value, CloudError>;
}

/// The real service, or a stand-in that speaks the same few requests.
pub struct Http {
    base: String,
    api_key: String,
    pub token: Option<String>,
    agent: ureq::Agent,
}

impl Http {
    pub fn new(base: &str, api_key: &str, token: Option<String>) -> Http {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(20)))
            .build();
        Http {
            base: base.to_owned(),
            api_key: api_key.to_owned(),
            token,
            agent: config.into(),
        }
    }

    /// The status and the body. A body that is not JSON is no answer.
    pub fn post(&self, path: &str, body: &Value) -> Result<(u16, Value), CloudError> {
        let mut request = self
            .agent
            .post(format!("{}{path}", self.base))
            .header("apikey", &self.api_key)
            .header("content-type", "application/json");
        if let Some(token) = &self.token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        let mut answer = request.send(body.to_string()).map_err(|_| CloudError::NoAnswer)?;
        let status = answer.status().as_u16();
        // The biggest page is 500 changes; ureq stops at 10 MB unless told otherwise.
        let text = answer
            .body_mut()
            .with_config()
            .limit(80 * 1024 * 1024)
            .read_to_string()
            .map_err(|_| CloudError::NoAnswer)?;
        let body = if text.is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&text).map_err(|_| CloudError::NoAnswer)?
        };
        Ok((status, body))
    }
}

impl Cloud for Http {
    fn call(&mut self, function: &str, arguments: Value) -> Result<Value, CloudError> {
        let (status, body) = self.post(&format!("/rest/v1/rpc/{function}"), &arguments)?;
        if status == 200 {
            return Ok(body);
        }
        let said = body.get("message").and_then(Value::as_str).unwrap_or_default();
        Err(match (status, said) {
            (_, "device_not_allowed") => CloudError::NotAllowed,
            (_, "signed_out" | "sign_in_again") | (401, _) => CloudError::SignedOut,
            (_, "full") => CloudError::Full,
            (_, "account_closed") => CloudError::Closed,
            (_, "too_often") => CloudError::TooOften,
            (500..=599 | 429, _) => CloudError::NoAnswer,
            // Its words only name a rule. What was sent is never repeated in an error.
            (_, said) => {
                CloudError::Refused(format!("{status} {}", said.chars().take(60).collect::<String>()))
            }
        })
    }
}
