// SPDX-License-Identifier: MIT
//! Shared receivers for the connection-bound inbox and completion tools.
use super::agent_media;
use super::handler::{
    ok_json, CodesenseCallToolParams, ReactParams, ReadMessagesParams, ReplyParams,
    SendMessageParams, SignalDoneParams,
};
use crate::commands::agent_inbox::{self, Caller, InboxHost};
use rmcp::{model::CallToolResult, ErrorData};
use std::{future::Future, sync::Arc};

pub(crate) async fn send_message(
    host: &Arc<dyn InboxHost>,
    caller: Caller<'_>,
    params: SendMessageParams,
) -> Result<CallToolResult, ErrorData> {
    let result = agent_inbox::send_message_request_with_story(
        host,
        caller,
        &params.to,
        &params.text,
        params.attach_file.as_deref(),
        params.on_click,
        params.content_type,
        params.reply_to.as_deref(),
        params.summary.as_deref(),
        params.kind,
        params.request_id.as_deref(),
        params.media.as_ref(),
        params.story_id.as_deref(),
    )
    .await
    .map_err(|e| ErrorData::internal_error(e, None))?;
    ok_json(
        serde_json::to_value(result).map_err(|e| ErrorData::internal_error(e.to_string(), None))?,
    )
}

pub(crate) async fn read_messages(
    host: &dyn InboxHost,
    caller: Caller<'_>,
    _params: ReadMessagesParams,
) -> Result<CallToolResult, ErrorData> {
    let (team, mut messages) = agent_inbox::read_messages_in_team(host, caller)
        .await
        .map_err(|e| ErrorData::internal_error(e, None))?;
    let candidates = team.map_or_else(Vec::new, |team| {
        agent_media::inbox_candidates(&team, &mut messages)
    });
    // Reactions are not mail: they ride alongside the messages and only when there are some.
    // The messages are already taken (marked read), so nothing after this point may fail the
    // call: an error here would lose them. Reactions that can't be read wait for the next read.
    let reactions = agent_inbox::take_reaction_notices(host, caller)
        .await
        .unwrap_or_else(|error| {
            log::warn!(target: "inbox", "reaction notices skipped on this read: {error}");
            Vec::new()
        });
    let value = if reactions.is_empty() {
        serde_json::json!({"messages":messages})
    } else {
        serde_json::json!({"messages":messages,"reactions":reactions})
    };
    // The messages are already taken: a picture that can't be shown is a note, never an
    // error.
    let budget = agent_media::Budget::for_reader(super::remote_authority::in_remote_call(), &value);
    let images = agent_media::blocks(&agent_media::Host(host), candidates, budget).await;
    agent_media::ok_json_with_images(value, images)
}

pub(crate) async fn react(
    host: &dyn InboxHost,
    caller: Caller<'_>,
    params: ReactParams,
) -> Result<CallToolResult, ErrorData> {
    let result = agent_inbox::react_request(
        host,
        caller,
        params.message_id,
        &params.emoji,
        params.remove,
    )
    .await
    .map_err(|e| ErrorData::internal_error(e, None))?;
    ok_json(
        serde_json::to_value(result).map_err(|e| ErrorData::internal_error(e.to_string(), None))?,
    )
}

/// What a pin call names, as far as it can be read from its params alone: a message or tile
/// key, or a file whose tile ref the handler still has to look up.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PinAsked {
    Target(agent_inbox::pins::PinTarget),
    File(String),
}

/// Read what `params` pins: exactly one of `message_id` and `tile`, and a tile names one of
/// `key` and `path`.
pub(crate) fn pin_target(params: &crate::mcp::handler::PinParams) -> Result<PinAsked, String> {
    use agent_inbox::pins::PinTarget;
    match (params.message_id, &params.tile) {
        (Some(id), None) => Ok(PinAsked::Target(PinTarget::Message(id))),
        (None, Some(tile)) => match (&tile.key, &tile.path) {
            (Some(key), None) => Ok(PinAsked::Target(PinTarget::Tile(key.clone()))),
            (None, Some(path)) => Ok(PinAsked::File(path.clone())),
            _ => Err("tile takes one of key or path".into()),
        },
        _ => Err("pin takes one of message_id or tile".into()),
    }
}

/// A pin call refused before it reached the thread.
pub(crate) fn pin_invalid(message: String) -> Result<CallToolResult, ErrorData> {
    let result = agent_inbox::pins::PinResult::Invalid { message };
    ok_json(
        serde_json::to_value(result).map_err(|e| ErrorData::internal_error(e.to_string(), None))?,
    )
}

pub(crate) async fn pin(
    host: &dyn InboxHost,
    caller: Caller<'_>,
    target: agent_inbox::pins::PinTarget,
    params: crate::mcp::handler::PinParams,
) -> Result<CallToolResult, ErrorData> {
    let result = agent_inbox::pins::pin_request(
        host,
        caller,
        target,
        params.position,
        params.preview,
        if params.restore == Some(true) {
            agent_inbox::pins::PinChange::Restore
        } else {
            agent_inbox::pins::PinChange::from(params.remove == Some(true))
        },
    )
    .await
    .map_err(|e| ErrorData::internal_error(e, None))?;
    ok_json(
        serde_json::to_value(result).map_err(|e| ErrorData::internal_error(e.to_string(), None))?,
    )
}

pub(crate) async fn reply(
    host: &Arc<dyn InboxHost>,
    caller: Caller<'_>,
    params: ReplyParams,
) -> Result<CallToolResult, ErrorData> {
    let result = agent_inbox::reply_request_with_story(
        host,
        caller,
        params.message_id,
        &params.text,
        params.summary.as_deref(),
        params.kind,
        None,
        params.request_id.as_deref(),
        params.media.as_ref(),
        params.story_id.as_deref(),
    )
    .await
    .map_err(|e| ErrorData::internal_error(e, None))?;
    ok_json(
        serde_json::to_value(result).map_err(|e| ErrorData::internal_error(e.to_string(), None))?,
    )
}

pub(crate) async fn signal_done<F, Fut>(
    connection: Option<String>,
    params: SignalDoneParams,
    finish: F,
) -> Result<CallToolResult, ErrorData>
where
    F: FnOnce(String, SignalDoneParams) -> Fut,
    Fut: Future<Output = Result<CallToolResult, ErrorData>>,
{
    let session =
        super::local_identity::session(params.session_id.as_deref(), connection.as_deref())?
            .to_string();
    if !matches!(
        params.status.trim(),
        "success" | "failed" | "needs-attention"
    ) {
        return Err(ErrorData::invalid_params(
            "status must be one of: success | failed | needs-attention",
            None,
        ));
    }
    finish(session, params).await
}

pub(crate) fn named_tool_request(
    params: CodesenseCallToolParams,
) -> Result<(String, serde_json::Map<String, serde_json::Value>), ErrorData> {
    let name = params.name.trim();
    if name.is_empty() {
        return Err(ErrorData::invalid_params("name must not be empty", None));
    }
    if name == "codesense_call_tool" {
        return Err(ErrorData::invalid_params(
            "codesense_call_tool cannot invoke itself",
            None,
        ));
    }
    Ok((name.to_string(), params.arguments.unwrap_or_default()))
}
