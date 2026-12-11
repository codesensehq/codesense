// SPDX-License-Identifier: MIT
use serde_json::{json, Value};
/// Describes the page binding; handlers retain their existing validation.
pub fn args_schema(name: &str) -> Value {
    if name == "openDiff" {
        return json!({"type":"object","properties":{"repo":{"type":"string"},"rev":{"type":"string"},"path":{"type":"string"},"storyId":{"type":"string"},"range":{"type":"object","properties":{"start":{"type":"integer","minimum":1},"end":{"type":"integer","minimum":1},"side":{"enum":["after"]}},"required":["start","end"],"additionalProperties":false}},"required":["repo","rev","path"],"additionalProperties":false});
    }
    if name == "storyChanges" {
        return serde_json::to_value(rmcp::schemars::schema_for!(
            crate::session_usage::story_changes::Params
        ))
        .expect("story changes schema");
    }
    if name == "storyTotals" {
        return serde_json::to_value(rmcp::schemars::schema_for!(
            crate::session_usage::story_totals::Params
        ))
        .expect("story totals schema");
    }
    if name == "whyLine" {
        return serde_json::to_value(rmcp::schemars::schema_for!(
            crate::attribution::why_line::Params
        ))
        .expect("why line schema");
    }
    if name == "openGifSettings" {
        return json!({"type":"object","properties":{},"additionalProperties":false});
    }
    if name == "sessionRecord" {
        return json!({"type":"object","properties":{"handle":{"type":"string","minLength":1}},"required":["handle"],"additionalProperties":false});
    }
    if matches!(name, "sessions.watchText" | "sessions.unwatchText") {
        return json!({"type":"object","properties":{"sessionId":{"type":"string","minLength":1}},"required":["sessionId"],"additionalProperties":false});
    }
    if name == "sessionRead" {
        return serde_json::to_value(rmcp::schemars::schema_for!(
            crate::session_usage::session_read::Params
        ))
        .expect("session read schema");
    }
    let string = || json!({"type":"string"});
    if name.starts_with("records.") {
        let mut required = if name == "records.collections" {
            vec![]
        } else if matches!(name, "records.list" | "records.search" | "records.create") {
            vec!["collection"]
        } else {
            vec!["collection", "id"]
        };
        if name == "records.search" {
            required.push("query");
        }
        if matches!(name, "records.readAt" | "records.restore") {
            required.push("commit");
        }
        if name == "records.setFields" {
            required.push("fields");
        }
        return json!({"type":"object","properties":{"collection":string(),"id":string(),"query":string(),"body":string(),"base":string(),"append":string(),"patch":{"type":"object","properties":{"find":string(),"replace":string()},"required":["find","replace"]},"fields":{"type":"object"},"commit":string(),"undo":{"type":"boolean"},"requestId":{"type":"string","maxLength":64},"limit":{"type":"integer"},"window":{"type":"array","items":{"type":"integer"},"minItems":2,"maxItems":2}},"required":required,"additionalProperties":false});
    }
    let properties = match name {
        "files.list" => {
            json!({"scope":{"enum":["team","private","story","agent"]},"team":string(),"storyId":string(),"agentId":string(),"dir":string()})
        }
        "files.read" => json!({"path":string(),"maxBytes":{"type":"integer","minimum":0}}),
        "mcp.tools" => json!({"server":string()}),
        "mcp.call" => json!({"server":string(),"tool":string(),"args":{"type":"object"}}),
        "app.read" => json!({"tool":string(),"args":{"type":"object"}}),
        "app.call" => json!({"verb":string(),"args":{"type":"object"},"why":string()}),
        "app.cancel" => json!({"verb":string()}),
        "app.settings" => json!({}),
        "app.signIn" => json!({"server":string()}),
        "app.sources" => json!({}),
        "app.setSettings" => json!({"patch":{"type":"object"}}),
        "app.view" => {
            json!({"collection":string(),"rows":{"type":"array","items":{"type":"object"}},"query":{},"selected":{"type":["string","null"]},"state":{"type":"object"}})
        }
        "files.move" => json!({"from":string(),"to":string()}),
        "files.delete" => json!({"path":string()}),
        "files.create" => {
            json!({"path":string(),"content":string(),"onCollision":{"enum":["keep-both","fail"]}})
        }
        "dismiss_agent_mark" => {
            json!({"sessionId":string(),"crashId":string(),"requestId":string()})
        }
        "subscribe" => {
            json!({"topic":string(),"collection":string(),"scope":string(),"team":string(),"storyId":string(),"agentId":string(),"dir":string(),"sinceRev":{"type":"integer"},"window":{"type":"array","items":{"type":"integer","minimum":0},"minItems":2,"maxItems":2}})
        }
        "page" => json!({"topic":string(),"collection":string(),"cursor":string()}),
        "unarchive" => {
            let id = json!({"type":"integer","minimum":1,"maximum":9_007_199_254_740_991_i64});
            json!({"messageIds":{"type":"array","items":id,"minItems":1},"restoreUnread":{"type":"array","items":id},"org":string(),"team":string()})
        }
        "markUnread" => {
            json!({"messageIds":{"type":"array","items":{"type":"integer","minimum":1,"maximum":9_007_199_254_740_991_i64},"minItems":1},"org":string(),"team":string()})
        }
        "inbox" => {
            json!({"conversation":{"type":"string","minLength":1},"countOnly":{"type":"boolean"},"before":{"type":"integer","minimum":1},"agentId":{"type":"string","minLength":1},"storyId":{"type":"string"},"sessionId":{"type":"string","minLength":1},"story":{"type":"string"}})
        }
        "unsubscribe" => json!({"topic":string(),"collection":string()}),
        "setUiState" => json!({"topic":string(),"patch":{"type":"object"},"requestId":string()}),
        "stopSession" | "closeTerminalTab" | "openAgentInbox" => json!({"handle":string()}),
        "openLauncher" => json!({"task":string(),"org":string(),"team":string()}),
        "openRoutineDraft" => {
            json!({"name":string(),"task":string(),"when":string(),"agent":string()})
        }
        "launchUnder" => json!({"handle":string(),"task":string()}),
        "gotoAgent" => json!({"agentId":string(),"preserveFocus":{"type":"boolean"}}),
        "moveWorkspace" => {
            json!({"teamKey":string(),"workspaceId":string(),"before":string(),"after":string()})
        }
        "showMenu" | "showPopover" => json!({
            "anchorRect":{"type":"object","properties":{"x":{"type":"number"},"y":{"type":"number"},"width":{"type":"number"},"height":{"type":"number"}},"required":["x","y","width","height"]},
            "target":{"enum":["row","text","frame"]},
            "text":{"type":"object","properties":{"editable":{"type":"boolean"},"hasSelection":{"type":"boolean"},"hasText":{"type":"boolean"},"password":{"type":"boolean"}}},
            "anchorId":string(),"row":{"type":"object"},"items":{"type":"array","items":{"$ref":"#/$defs/menuItem"}},"kind":string(),"sessionId":string()
        }),
        "focusOut" => json!({"direction":{"enum":["forward","backward"]}}),
        "sendToSession" => json!({"target":string(),"text":string()}),
        "sendPrompt" => json!({"handle":string(),"text":string(),"submit":{"type":"boolean"}}),
        "sendToWorkspaceTab" => {
            json!({"sessionId":string(),"text":string(),"mode":{"enum":["prompt","command"]}})
        }
        "sendAsHuman" => json!({
            "to":string(),"text":string(),"team":{"type":"object"},
            "inReplyTo":{"type":"integer","minimum":1},"attachFile":string(),"replyTo":string(),"summary":string(),
            "media":human_media()
        }),
        "postMessage" => json!({"to":string(),"text":string(),"team":{"type":"object"}}),
        "loadMedia" => {
            json!({"messageId":{"type":"integer","minimum":1},"org":string(),"team":string()})
        }
        "replyAsHuman" => {
            json!({"messageId":{"type":"integer"},"text":string(),"media":human_media()})
        }
        "gifSearch" => json!({
            "query":{"type":"string","minLength":1,"maxLength":crate::gif::MAX_QUERY_CHARS},
            "ids":{"type":"array","minItems":1,"maxItems":crate::gif::MAX_IDS,"items":{"type":"string","pattern":crate::gif::ID_PATTERN}},
            "limit":{"type":"integer","minimum":1,"maximum":crate::gif::MAX_LIMIT},
            "provider":{"enum":["giphy","klipy"]},
            "cursor":{"type":"integer","minimum":1},
            "org":string(),"team":string()
        }),
        "gifProvider" => json!({"org":string(),"team":string()}),
        "gifPicked" => json!({
            "provider":{"enum":["giphy","klipy"]},
            "id":{"type":"string","pattern":crate::gif::ID_PATTERN}
        }),
        "react" => {
            json!({"messageId":{"type":"integer"},"emoji":string(),"remove":{"type":"boolean"}})
        }
        "runPrompt" => json!({"target":string(),"prompt":string()}),
        "runSkill" => json!({"skill":string(),"args":{"type":"array","items":string()}}),
        "setStatus" => {
            json!({"path":{"oneOf":[string(),{"type":"array","items":string()}]},"status":string()})
        }
        "setField" => {
            json!({"path":string(),"field":string(),"value":{},"fields":{"type":"object"}})
        }
        "closeWorkspace" => {
            json!({"target":string(),"removeWorktree":{"type":"boolean"},"discardUnsaved":{"type":"boolean"}})
        }
        "openWorkspace" => {
            json!({"storyId":string(),"target":{"type":"object","properties":{"kind":{"enum":["story","epic","branch","dir","team-workspace"]},"storyId":string(),"path":string(),"name":string(),"worktree":string(),"createWorktree":{"type":"boolean"},"team":string(),"org":string(),"seatWorktree":{"type":"object","properties":{"kind":{"enum":["branch","commit"]},"commit":string()}}}},"agent":string(),"model":string(),"role":string(),"mode":string(),"headed":{"type":"boolean"},"initialPrompt":string(),"sessionMode":{"enum":["new","focus"]}})
        }
        "openTab" => json!({"workspaceId":string(),"agent":{"type":"boolean"}}),
        "openFile" => {
            json!({"path":string(),"team":string(),"newTab":{"type":"boolean"},"preview":{"type":"boolean"}})
        }
        "readWorkspace" => json!({"path":string(),"team":string()}),
        "routineResult" | "routineStatus" | "routineRefresh" | "routineCancel" | "routine" => {
            json!({"key":string()})
        }
        "getWorkspaceStatus" => json!({"storyId":string()}),
        "commands.register" => json!({"ids":{"type":"array","items":string()}}),
        "commands.run" => json!({"id":string(),"args":{}}),
        "pins" | "pin" | "unpin" | "restorePin" | "replacePin" | "reorderPins" => {
            let id = json!({"type":"integer","minimum":1,"maximum":9_007_199_254_740_991_i64});
            let mut thread =
                json!({"agentId":string(),"storyId":string(),"org":string(),"team":string()});
            match name {
                "pin" => {
                    thread["messageId"] = id;
                    thread["position"] = json!({"type":"integer","minimum":0});
                    thread["preview"] = pin_preview_schema();
                }
                "unpin" => thread["messageId"] = id,
                "restorePin" => {
                    thread["messageId"] = id.clone();
                    thread["replacing"] = id;
                }
                "replacePin" => {
                    thread["messageId"] = id.clone();
                    thread["replaces"] = id;
                }
                "reorderPins" => thread["messageIds"] = json!({"type":"array","items":id}),
                _ => {}
            }
            thread
        }
        _ => json!({}),
    };
    let required: &[&str] = match name {
        "loadMedia" => &["messageId"],
        "gifPicked" => &["provider", "id"],
        "files.read" | "files.delete" => &["path"],
        "mcp.tools" => &["server"],
        "mcp.call" => &["server", "tool"],
        "app.read" => &["tool"],
        "app.call" | "app.cancel" => &["verb"],
        "app.view" => &["collection", "rows"],
        "app.setSettings" => &["patch"],
        "files.move" => &["from", "to"],
        "files.create" => &["path", "onCollision"],
        "markUnread" | "unarchive" => &["messageIds"],
        "dismiss_agent_mark" => &["sessionId", "crashId"],
        "showMenu" => &["anchorRect"],
        "showPopover" => &["kind", "anchorRect"],
        "subscribe" | "unsubscribe" => &["topic"],
        "page" => &["topic", "cursor"],
        "setUiState" => &["topic", "patch"],
        "stopSession" | "closeTerminalTab" | "launchUnder" | "openAgentInbox" => &["handle"],
        "openLauncher" => &["task"],
        "openRoutineDraft" => &["name", "task"],
        "gotoAgent" => &["agentId"],
        "moveWorkspace" => &["teamKey", "workspaceId"],
        "sendToSession" => &["target", "text"],
        "sendPrompt" => &["handle", "text"],
        "sendToWorkspaceTab" => &["sessionId", "text"],
        "runPrompt" => &["target", "prompt"],
        "runSkill" => &["skill"],
        "setStatus" => &["path", "status"],
        "setField" => &["path"],
        "openFile" | "readWorkspace" => &["path"],
        "closeWorkspace" => &["target"],
        "commands.register" => &["ids"],
        "commands.run" => &["id"],
        "pins" => &["agentId"],
        "pin" | "unpin" | "restorePin" => &["agentId", "messageId"],
        "replacePin" => &["agentId", "messageId", "replaces"],
        "reorderPins" => &["agentId", "messageIds"],
        _ => &[],
    };
    let mut schema = json!({"type":"object","properties":properties,"required":required,"additionalProperties":true});
    if matches!(name, "showMenu" | "showPopover") {
        schema["$defs"] = json!({
            "menuGlyph":{"oneOf":[{"type":"string"},
                {"type":"object","properties":{"kind":{"const":"stageRail"},"role":{"enum":["not_started","active","review","blocked","done"]},"ready":{"type":"boolean"}},"required":["kind"]},
                {"type":"object","properties":{"kind":{"const":"statusMark"},"mark":{"type":"string"},"size":{"enum":[6,8]},"still":{"type":"boolean"}},"required":["kind","mark"]},
                {"type":"object","properties":{"kind":{"const":"fileKindIcon"},"fileKind":{"type":"string"}},"required":["kind","fileKind"]}]},
            "menuItem":{"oneOf":[{"type":"string"},{"type":"object","properties":{
                "id":{"type":"string"},"label":{"type":"string"},"icon":{"$ref":"#/$defs/menuGlyph"},"count":{"type":"number"},
                "checked":{"type":"boolean"},"enabled":{"type":"boolean"},"separator":{"type":"boolean"},"radioGroup":{"type":"string"},
                "submenu":{"type":"array","items":{"$ref":"#/$defs/menuItem"}},
                "segmented":{"type":"array","items":{"$ref":"#/$defs/menuItem"}}
            },"required":["id"]}]}
        });
    }
    if name == "moveWorkspace" {
        schema["oneOf"] = json!([{"required":["before"]},{"required":["after"]}]);
    }
    schema
}
pub fn result_schema(name: &str) -> Value {
    if name == "openDiff" {
        return json!({"oneOf":[{"type":"object","properties":{"status":{"const":"opened"}},"required":["status"]},{"type":"object","properties":{"status":{"const":"commitNotLocal"},"reason":{"type":"string"},"fetchCommand":{"type":"string"}},"required":["status","reason","fetchCommand"]},{"type":"object","properties":{"status":{"enum":["worktreeRemoved","refused","unavailable"]},"reason":{"type":"string"}},"required":["status","reason"]}]});
    }
    // A refused or failed MCP call: `McpCallError::to_value`.
    let mcp_error = || json!({"type":"object","properties":{"status":{"const":"error"},"error":{"enum":["not-granted","unknown-server","needs-login","tool-refused","upstream","timeout"]},"message":{"type":"string"},"server":{"type":"string"}},"required":["status","error","message"]});
    match name {
        "mcp.tools" => json!({"oneOf":[
            {"type":"object","properties":{"tools":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"description":{"type":"string"},"inputSchema":{"type":"object"},"readOnly":{"type":"boolean"}},"required":["name","description","inputSchema","readOnly"]}}},"required":["tools"]},
            mcp_error()
        ]}),
        "mcp.call" | "app.read" => json!({"oneOf":[
            {"type":"object","properties":{"content":{"type":"array"},"structuredContent":{"type":"object"},"isError":{"type":"boolean"}},"required":["content","isError"]},
            mcp_error()
        ]}),
        "app.call" => json!({"oneOf":[
            {"type":"object","properties":{"status":{"const":"ok"},"result":{"type":"object"}},"required":["status","result"]},
            {"type":"object","properties":{"status":{"const":"cancelled"}},"required":["status"]},
            {"type":"object","properties":{"status":{"const":"error"},"error":{"enum":["not-granted","unknown-verb","invalid-args","unknown-server","needs-login","tool-refused","upstream","timeout"]},"message":{"type":"string"},"server":{"type":"string"}},"required":["status","error","message"]}
        ]}),
        "app.cancel" => {
            json!({"type":"object","properties":{"status":{"const":"ok"},"cancelled":{"type":"boolean"}},"required":["status","cancelled"]})
        }
        "app.settings" | "app.setSettings" => json!({"oneOf":[
            {"type":"object","properties":{"status":{"const":"ok"},"settings":{"type":"object"}},"required":["status","settings"]},
            {"type":"object","properties":{"status":{"const":"error"},"error":{"enum":["not-granted","unavailable","invalid-settings"]},"message":{"type":"string"}},"required":["status","error","message"]}
        ]}),
        "app.signIn" => json!({"oneOf":[
            {"type":"object","properties":{"status":{"const":"ok"},"started":{"type":"boolean"},"signedIn":{"type":"boolean"}},"required":["status","started","signedIn"]},
            {"type":"object","properties":{"status":{"const":"error"},"error":{"enum":["not-granted","unknown-server","upstream","unknown-source","which-source","sign-in-failed"]},"message":{"type":"string"}},"required":["status","error","message"]}
        ]}),
        "app.sources" => json!({"oneOf":[
            {"type":"object","properties":{"status":{"const":"ok"},"sources":{"type":"array","items":{"type":"object","properties":{"server":{"type":"string"},"signIn":{"type":"object","properties":{"state":{"enum":["signed-in","needs-sign-in","unknown"]},"checkedAt":{"type":["integer","null"]}},"required":["state","checkedAt"]}},"required":["server","signIn"]}}},"required":["status","sources"]},
            {"type":"object","properties":{"status":{"const":"error"},"error":{"enum":["not-granted","unknown-server","upstream"]},"message":{"type":"string"}},"required":["status","error","message"]}
        ]}),
        "app.view" => json!({"oneOf":[
            {"type":"object","properties":{"status":{"const":"ok"},"rows":{"type":"integer"},"cached":{"type":"integer"}},"required":["status","rows","cached"]},
            {"type":"object","properties":{"status":{"const":"error"},"error":{"enum":["not-granted","invalid-view"]},"message":{"type":"string"}},"required":["status","error","message"]}
        ]}),
        "files.list" => {
            json!({"type":"object","properties":{"rows":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"path":{"type":"string"},"name":{"type":"string"},"kind":{"enum":["dir","file","story","epic"]},"size":{"type":["number","null"]},"mtime":{"type":["number","null"]},"inheritedFrom":{"type":"string"},"gitState":{"type":"string"}},"required":["id","path","name","kind"]}}},"required":["rows"]})
        }
        "files.read" => {
            json!({"type":"object","properties":{"text":{"type":"string"},"bytesUrl":{"type":"string"},"size":{"type":"number"},"truncated":{"type":"boolean"},"sha256":{"type":"string"}},"required":["size","truncated","sha256"]})
        }
        "files.create" => {
            json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]})
        }
        "files.delete" => {
            json!({"type":"object","properties":{"deletedPath":{"type":"string"}},"required":["deletedPath"]})
        }
        "files.move" => {
            json!({"type":"object","properties":{"fromPath":{"type":"string"},"toPath":{"type":"string"}},"required":["fromPath","toPath"]})
        }
        "gifSearch" => {
            let candidate = json!({"type":"object","properties":{
                "provider":{"enum":["giphy","klipy"]},"id":{"type":"string"},"title":{"type":"string"},
                "url":{"type":"string"},"previewUrl":{"type":"string"},
                "width":{"type":"integer"},"height":{"type":"integer"},"autoLoads":{"type":"boolean"},
                "previewData":{"type":"string","pattern":"^data:image/(gif|png|webp|jpeg);base64,"}
            },"required":["provider","id","title","url","previewUrl","width","height","autoLoads"]});
            json!({"oneOf":[
                {"type":"object","properties":{"status":{"const":"ok"},"provider":{"enum":["giphy","klipy"]},"candidates":{"type":"array","maxItems":crate::gif::MAX_LIMIT,"items":candidate},"next":{"type":["integer","null"],"minimum":1}},"required":["status","provider","candidates"]},
                {"type":"object","properties":{"status":{"const":"error"},"error":{"enum":["noProvider","keychainUnavailable","invalidKey","rateLimited","providerUnavailable","badQuery","mediaOff"]},"message":{"type":"string"},"retryAfter":{"type":"integer","minimum":1}},"required":["status","error","message"]}
            ]})
        }
        "gifProvider" => json!({"oneOf":[
            {"type":"object","properties":{"status":{"const":"ok"},"provider":{"enum":["giphy","klipy"]}},"required":["status","provider"]},
            {"type":"object","properties":{"status":{"const":"error"},"error":{"enum":["noProvider","mediaOff"]},"message":{"type":"string"}},"required":["status","error","message"]}
        ]}),
        "gifPicked" => json!({"oneOf":[
            {"type":"object","properties":{"status":{"const":"ok"}},"required":["status"]},
            {"type":"object","properties":{"status":{"const":"error"},"error":{"const":"badQuery"},"message":{"type":"string"}},"required":["status","error","message"]}
        ]}),
        "unarchive" => {
            json!({"type":"object","properties":{"unarchived":{"type":"integer","minimum":0}},"required":["unarchived"]})
        }
        "markUnread" => {
            json!({"type":"object","properties":{"marked":{"type":"integer","minimum":0}},"required":["marked"]})
        }
        "openLauncher" | "openRoutineDraft" => {
            json!({"type":"object","properties":{"opened":{"type":"boolean"}},"required":["opened"]})
        }
        "moveWorkspace" => {
            json!({"type":"object","properties":{"moved":{"type":"boolean"}},"required":["moved"]})
        }
        "showMenu" => {
            json!({"oneOf":[{"type":"object","properties":{"closed":{"const":true}},"required":["closed"]},{"type":"object","properties":{"itemId":{"type":"string"},"row":{},"builtin":{"type":"boolean"}},"required":["itemId","row"]}]})
        }
        "openGifSettings" => {
            json!({"type":"object","properties":{"opened":{"const":true}},"required":["opened"]})
        }
        "showPopover" => {
            json!({"type":"object","properties":{"closed":{"const":true}},"required":["closed"]})
        }
        "focusOut" | "focusTerminal" => {
            json!({"type":"object","properties":{"focused":{"type":"boolean"}},"required":["focused"]})
        }
        "getDocDir" | "getEpicHandle" => json!({"type":["string","null"]}),
        "canPasteToTerminal" => json!({"type":"boolean"}),
        "commands.list" => {
            json!({"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"label":{"type":"string"},"scope":{"enum":["global","slot-visible","slot-focused"]},"binding":{"type":"string"},"dashboard":{"type":"string"},"active":{"type":"boolean"},"humanOnly":{"type":"boolean"}},"required":["id","label","scope","binding","dashboard","active","humanOnly"]}})
        }
        "commands.run" => {
            json!({"type":"object","properties":{"requested":{"const":true}},"required":["requested"]})
        }
        "commands.register" => {
            json!({"type":"object","properties":{"active":{"type":"array","items":{"type":"string"}}},"required":["active"]})
        }
        "pins" | "pin" | "unpin" | "restorePin" | "replacePin" | "reorderPins" => {
            let pin = json!({"type":"object","properties":{"messageId":{"type":"integer"},"position":{"type":"integer","minimum":0},"pinnedBy":{"type":"string"},"pinnedAtMs":{"type":"integer"},"message":pin_message_schema(),"preview":pin_preview_schema(),"previewAtMs":{"type":"integer"}},"required":["messageId","position","pinnedBy","pinnedAtMs"]});
            json!({"oneOf":[
                {"type":"object","properties":{"status":{"const":"pins"},"org":{"type":"string"},"team":{"type":"string"},"agentId":{"type":"string"},"storyId":{"type":"string"},"pins":{"type":"array","items":pin},"outcome":{"enum":["pinned","updated","unpinned","restored","replaced","unchanged"]}},"required":["status","org","team","agentId","storyId","pins"]},
                {"type":"object","properties":{"status":{"const":"invalid"},"message":{"type":"string"}},"required":["status","message"]}
            ]})
        }
        "closeTerminalTab" => {
            json!({"type":"object","properties":{"closed":{"type":"boolean"}},"required":["closed"]})
        }
        "setStatus" => {
            json!({"type":"array","items":{"type":"object","properties":{"path":{"type":"string"},"ok":{"type":"boolean"}}}})
        }
        "sessions" | "agents" | "worktrees" | "machines" | "routines" => {
            json!({"type":"array","items":{"type":"object"}})
        }
        _ => {
            json!({"description":"JSON result of the existing host handler; see get_live_data_contract for its fields."})
        }
    }
}

/// The pinned message a pin row carries: its sender, time, the first
/// `PINNED_TEXT_MAX_CHARS` characters of its text and, when the sender set them, a content type and summary.
fn pin_message_schema() -> Value {
    json!({"type":"object","properties":{
        "from":{"type":"string"},"createdAtMs":{"type":"integer"},
        "text":{"type":"string","maxLength":crate::weft::pins::PINNED_TEXT_MAX_CHARS},
        "contentType":{"type":"string"},"summary":{"type":"string"}
    },"required":["from","createdAtMs","text"]})
}

/// A pin's optional preview (`weft::pins::PinPreview`): what a folded pin shows.
fn pin_preview_schema() -> Value {
    let text = |max: u32| json!({"type":"string","maxLength":max});
    let status = json!({"enum":["on-track","running","needs-you","not-updating"]});
    json!({"type":"object","additionalProperties":false,"properties":{
        "shortName":text(24),"value":text(32),"unit":text(64),"status":status,
        "chart":{"oneOf":[
            {"type":"object","properties":{"kind":{"const":"segments"},"segments":{"type":"array","items":status,"minItems":1,"maxItems":24},"label":text(160)},"required":["kind","segments","label"]},
            {"type":"object","properties":{"kind":{"const":"progress"},"percent":{"type":"number","minimum":0,"maximum":100},"label":text(160)},"required":["kind","percent","label"]},
            {"type":"object","properties":{"kind":{"const":"stack"},"parts":{"type":"array","minItems":1,"maxItems":8,"items":{"type":"object","properties":{"label":text(32),"value":{"type":"number","minimum":0}},"required":["label","value"]}},"label":text(160)},"required":["kind","parts","label"]}
        ]},
        "lines":{"type":"array","items":text(160),"maxItems":3}
    }})
}

/// The person's optional picture on `sendAsHuman`/`replyAsHuman`: an HTTPS `url` with alt
/// text and, for a GIF from `gifSearch`, its provider and id. The host takes it from the
/// Inbox pane only and never a `path`; `null` is no picture.
fn human_media() -> Value {
    json!({"type":["object","null"],"properties":{
        "url":{"type":"string","minLength":1},"alt":{"type":"string","minLength":1},
        "provider":{"enum":["giphy","klipy"]},"providerId":{"type":"string","pattern":crate::gif::ID_PATTERN}
    },"required":["url","alt"],"additionalProperties":false})
}
