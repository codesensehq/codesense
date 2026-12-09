// SPDX-License-Identifier: MIT
//! One Keychain item per server: service `codesense-mcp`, account = the server id. The value is
//! JSON, `{kind, access_token, refresh_token?, expires_at?}`; the OAuth login writes this same item. Tokens are `Secret`s and are never logged, printed or returned.
use crate::commands::credential_store::{CredentialError, CredentialStore, KeychainStore, Secret};
use std::sync::Arc;

pub(crate) const SERVICE: &str = "codesense-mcp";

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CredentialKind {
    Bearer,
    Oauth,
}

#[derive(Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct StoredCredential {
    pub(crate) kind: CredentialKind,
    pub(crate) access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) refresh_token: Option<String>,
    /// Unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) expires_at: Option<u64>,
    /// OAuth only: the client the login used, and the endpoint a refresh posts to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) token_endpoint: Option<String>,
}

impl std::fmt::Debug for StoredCredential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StoredCredential(<redacted>)")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CredentialsError {
    /// The store could not be read or written.
    Store,
    /// The item is there but is not a credential.
    Unreadable,
}

#[derive(Clone)]
pub(crate) struct HubCredentials {
    store: Arc<dyn CredentialStore>,
}

impl HubCredentials {
    pub(crate) fn new(store: Arc<dyn CredentialStore>) -> Self {
        Self { store }
    }

    pub(crate) fn keychain() -> Self {
        Self::new(Arc::new(KeychainStore::new(SERVICE)))
    }

    /// The stored credential of server `id`; `Ok(None)` when there is none. The store is
    /// blocking, so the call runs off the async threads.
    pub(crate) async fn read(&self, id: &str) -> Result<Option<StoredCredential>, CredentialsError> {
        let (store, id) = (self.store.clone(), id.to_string());
        let item = tokio::task::spawn_blocking(move || store.get(&id))
            .await
            .map_err(|_| CredentialsError::Store)?
            .map_err(|_: CredentialError| CredentialsError::Store)?;
        item.map(|secret| {
            serde_json::from_str(secret.expose()).map_err(|_| CredentialsError::Unreadable)
        })
        .transpose()
    }

    pub(crate) async fn write(
        &self,
        id: &str,
        credential: &StoredCredential,
    ) -> Result<(), CredentialsError> {
        let value = Secret::new(
            serde_json::to_string(credential).map_err(|_| CredentialsError::Unreadable)?,
        );
        let (store, id) = (self.store.clone(), id.to_string());
        tokio::task::spawn_blocking(move || store.set(&id, &value))
            .await
            .map_err(|_| CredentialsError::Store)?
            .map_err(|_| CredentialsError::Store)
    }
}
