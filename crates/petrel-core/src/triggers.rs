//! Triggers and `## heading` versions for copyable collections.
//!
//! Mirrors `src/collection/snippetText.ts` and `src/collection/versions.ts`: every copyable collection
//! (Prompts, Snippets, Templates, Commands, or any collection marked `copy: yes` in `.petrel`) can carry
//! `;trigger` lines at the top of a note or inside each `## heading` version. Used by `outside::card` and
//! the system-wide expander (`src-tauri/src/expand.rs`).

use std::collections::HashMap;

use anyhow::Result;

use crate::notes::{Note, NoteQuery, TopicFace};
use crate::Store;

/// Top-level folder name substrings treated as copyable collections unless `.petrel` overrides `copy:`.
const COPY_WORDS: &[&str] = &[
    "prompt",
    "snippet",
    "template",
    "repl",
    "command",
    "signature",
    "boilerplate",
    "copy",
];

/// One triggerable entry extracted from a copyable note (or one `## heading` version of it).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TriggerEntry {
    pub trigger: String,
    /// True when the trigger came from an explicit `;trigger` line rather than the note's title.
    pub explicit: bool,
    /// Note-level explicit `;trigger` shared across versions when this version also defines its own trigger.
    pub group_trigger: Option<String>,
    pub note_id: i64,
    pub path: String,
    pub folder: String,
    pub title: String,
    /// The `## heading` name when this entry comes from a multi-version note.
    pub version: Option<String>,
    /// Text ready to insert/paste, with its `;trigger` line removed.
    pub body: String,
}

/// Whether `folder` belongs to a copyable collection (`toCopy` in `src/library/faces.ts`).
pub fn to_copy(folder: &str, faces: &HashMap<String, TopicFace>) -> bool {
    let top = folder.split('/').next().unwrap_or("");
    if top.is_empty() || top == "inbox" || top == "journal" {
        return false;
    }
    if let Some(face) = faces.get(top) {
        if face.copy == "yes" {
            return true;
        }
        if face.copy == "no" {
            return false;
        }
    }
    let low = top.to_lowercase();
    COPY_WORDS.iter().any(|w| low.contains(w))
}

/// Parses a standalone `;trigger` line (`;sig` -> `Some("sig")`).
pub fn parse_trigger_line(line: &str) -> Option<String> {
    let t = line.trim();
    let rest = t.strip_prefix(';')?;
    let count = rest.chars().count();
    if count == 0 || count > 24 {
        return None;
    }
    if !rest.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-') {
        return None;
    }
    Some(rest.to_lowercase())
}

fn is_fence(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("```") || t.starts_with("~~~")
}

fn parse_h2(line: &str) -> Option<String> {
    let rest = line.strip_prefix("##")?;
    if !rest.starts_with(|c: char| c.is_whitespace()) {
        return None;
    }
    let name = rest.trim().trim_end_matches('#').trim();
    (!name.is_empty()).then(|| name.to_string())
}

fn title_trigger(title: &str) -> String {
    title.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

fn trim_blank_lines(lines: &[&str]) -> String {
    let start = lines.iter().position(|l| !l.is_empty()).unwrap_or(lines.len());
    let end = lines.iter().rposition(|l| !l.is_empty()).map_or(start, |i| i + 1);
    lines[start..end].join("\n")
}

/// Finds and removes the first standalone `;trigger` line outside fenced code blocks.
fn extract_trigger<'a>(lines: &[&'a str]) -> (Option<String>, Vec<&'a str>) {
    let mut fence = false;
    for (i, &line) in lines.iter().enumerate() {
        if is_fence(line) {
            fence = !fence;
            continue;
        }
        if fence {
            continue;
        }
        if let Some(trig) = parse_trigger_line(line) {
            let mut rest = Vec::with_capacity(lines.len().saturating_sub(1));
            rest.extend_from_slice(&lines[..i]);
            rest.extend_from_slice(&lines[i + 1..]);
            return (Some(trig), rest);
        }
    }
    (None, lines.to_vec())
}

struct Section<'a> {
    name: Option<String>,
    lines: Vec<&'a str>,
}

fn split_sections(body: &str) -> (usize, Vec<Section<'_>>) {
    let mut sections: Vec<Section<'_>> = Vec::new();
    let mut name: Option<String> = None;
    let mut buf: Vec<&str> = Vec::new();
    let mut fence = false;
    let mut heads = 0usize;

    for raw in body.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if is_fence(line) {
            fence = !fence;
        }
        if !fence {
            if let Some(h) = parse_h2(line) {
                sections.push(Section { name, lines: buf });
                name = Some(h);
                buf = Vec::new();
                heads += 1;
                continue;
            }
        }
        buf.push(line);
    }
    sections.push(Section { name, lines: buf });
    (heads, sections)
}

/// Extracts all trigger entries (single-version or multi-version `## headings`) from a copyable note.
pub fn entries_of(note: &Note) -> Vec<TriggerEntry> {
    let (heads, sections) = split_sections(&note.body);
    if heads < 2 {
        let lines: Vec<&str> = note.body.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
        let (trig, rest) = extract_trigger(&lines);
        let body = trim_blank_lines(&rest);
        let explicit = trig.is_some();
        let trigger = trig.unwrap_or_else(|| title_trigger(&note.title));
        if trigger.is_empty() || body.is_empty() {
            return Vec::new();
        }
        return vec![TriggerEntry {
            trigger,
            explicit,
            group_trigger: None,
            note_id: note.id,
            path: note.path.clone(),
            folder: note.folder.clone(),
            title: note.title.clone(),
            version: None,
            body,
        }];
    }

    let (pre_trig, pre_lines) = extract_trigger(&sections[0].lines);
    let note_explicit = pre_trig.is_some();
    let note_trigger = pre_trig.unwrap_or_else(|| title_trigger(&note.title));
    let mut out = Vec::new();

    let pre_body = trim_blank_lines(&pre_lines);
    if !pre_body.trim().is_empty() && !note_trigger.is_empty() {
        out.push(TriggerEntry {
            trigger: note_trigger.clone(),
            explicit: note_explicit,
            group_trigger: None,
            note_id: note.id,
            path: note.path.clone(),
            folder: note.folder.clone(),
            title: note.title.clone(),
            version: Some("First".into()),
            body: pre_body,
        });
    }

    for sec in sections.iter().skip(1) {
        let (v_trig, v_lines) = extract_trigger(&sec.lines);
        let v_body = trim_blank_lines(&v_lines);
        let v_explicit = v_trig.is_some() || note_explicit;
        let group_trigger = match (&v_trig, note_explicit) {
            (Some(vt), true) if vt != &note_trigger => Some(note_trigger.clone()),
            _ => None,
        };
        let trigger = v_trig.unwrap_or_else(|| note_trigger.clone());
        if v_body.is_empty() || trigger.is_empty() {
            continue;
        }
        out.push(TriggerEntry {
            trigger,
            explicit: v_explicit,
            group_trigger,
            note_id: note.id,
            path: note.path.clone(),
            folder: note.folder.clone(),
            title: note.title.clone(),
            version: Some(sec.name.clone().unwrap_or_else(|| "First".into())),
            body: v_body,
        });
    }
    out
}

/// Removes standalone `;trigger` lines (top-level and per `##` version) outside fenced code blocks.
pub fn strip_triggers(body: &str) -> String {
    let (heads, sections) = split_sections(body);
    if heads < 2 {
        let lines: Vec<&str> = body.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
        let (_, rest) = extract_trigger(&lines);
        return trim_blank_lines(&rest);
    }
    let mut out: Vec<String> = Vec::new();
    let (_, pre_lines) = extract_trigger(&sections[0].lines);
    let pre = trim_blank_lines(&pre_lines);
    if !pre.trim().is_empty() {
        out.push(pre);
    }
    for sec in sections.iter().skip(1) {
        let (_, v_lines) = extract_trigger(&sec.lines);
        let text = trim_blank_lines(&v_lines);
        let heading = sec.name.as_deref().unwrap_or("First");
        if text.is_empty() {
            out.push(format!("## {heading}"));
        } else {
            out.push(format!("## {heading}\n{text}"));
        }
    }
    out.join("\n\n")
}

/// Indexes all trigger entries across every copyable collection in `store`.
pub fn index(store: &Store) -> Result<Vec<TriggerEntry>> {
    let faces = store.topic_faces().unwrap_or_default();
    let folders = store.note_folders()?;
    let mut out = Vec::new();
    for f in folders {
        if !to_copy(&f.path, &faces) {
            continue;
        }
        let query = NoteQuery { folder: Some(f.path.clone()), pinned: None, limit: Some(500) };
        let notes = store.list_notes(&query)?;
        for sum in notes {
            if let Ok(note) = store.peek_note(sum.id) {
                out.extend(entries_of(&note));
            }
        }
    }
    Ok(out)
}

/// Resolves exact explicit `;trigger` matches for system-wide expansion.
/// Only explicit `;trigger` lines fire globally so plain note titles never hijack typing in other apps.
pub fn resolve_exact<'a>(entries: &'a [TriggerEntry], typed: &str) -> Vec<&'a TriggerEntry> {
    let q = typed.to_lowercase();
    if q.is_empty() {
        return Vec::new();
    }
    entries
        .iter()
        .filter(|e| e.explicit && (e.trigger == q || e.group_trigger.as_deref() == Some(q.as_str())))
        .collect()
}

/// True when `text` has any unescaped `{{blank}}` that requires user input (anything other than plain
/// `{{today}}` or `{{clipboard}}` without defaults/choices).
pub fn has_interactive_blanks(text: &str) -> bool {
    let mut rest = text;
    while let Some(at) = rest.find("{{") {
        let escaped = rest[..at].ends_with('\\');
        let Some(end) = rest[at + 2..].find("}}").map(|e| at + 2 + e) else { break };
        let inner = &rest[at + 2..end];
        if !escaped && !inner.contains('{') && !inner.contains('}') && !inner.contains('\n') {
            let trimmed = inner.trim();
            let has_default = trimmed.contains('|');
            let has_choices = trimmed
                .split_once(':')
                .is_some_and(|(_, c)| c.split('/').filter(|x| !x.trim().is_empty()).count() >= 2);
            let is_auto = !has_default
                && !has_choices
                && matches!(trimmed.to_lowercase().as_str(), "today" | "clipboard");
            if !is_auto {
                return true;
            }
        } else if !escaped && (inner.contains('{') || inner.contains('}') || inner.contains('\n')) {
            rest = &rest[at + 2..];
            continue;
        }
        rest = &rest[end + 2..];
    }
    false
}

/// Fills self-filling blanks (`{{today}}` and `{{clipboard}}`) and unescapes `\{{`.
pub fn fill_auto(text: &str, clipboard: &str) -> String {
    let today = chrono::Local::now().format("%-d %B %Y").to_string();
    let values = vec![("today".to_string(), today), ("clipboard".to_string(), clipboard.to_string())];
    crate::outside::fill(text, &values)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(folder: &str, title: &str, body: &str) -> Note {
        Note {
            id: 1,
            path: format!("{folder}/{title}.md"),
            folder: folder.into(),
            title: title.into(),
            body: body.into(),
            tags: vec![],
            pinned: false,
            hash: String::new(),
            created_at: 0,
            modified_at: 0,
            version_count: 0,
        }
    }

    #[test]
    fn to_copy_matches_defaults_and_overrides() {
        let mut faces = HashMap::new();
        faces.insert("Emails".into(), TopicFace { color: "".into(), mark: "".into(), copy: "yes".into() });
        faces.insert("Prompts".into(), TopicFace { color: "".into(), mark: "".into(), copy: "no".into() });
        assert!(to_copy("Snippets", &faces));
        assert!(to_copy("Snippets/Work", &faces));
        assert!(to_copy("Templates", &faces));
        assert!(to_copy("Emails/Sales", &faces));
        assert!(!to_copy("Prompts", &faces));
        assert!(!to_copy("Notes", &faces));
        assert!(!to_copy("inbox", &faces));
        assert!(!to_copy("journal", &faces));
        assert!(to_copy("Prompts", &HashMap::new()));
    }

    #[test]
    fn multi_version_shared_and_per_version_triggers() {
        let n = note(
            "Prompts",
            "Sign-off",
            ";sig\n\n## Formal\n;sigf\nBest regards,\n\n## Casual\nCheers,\n",
        );
        let es = entries_of(&n);
        assert_eq!(es.len(), 2);
        assert_eq!(es[0].trigger, "sigf");
        assert_eq!(es[0].group_trigger.as_deref(), Some("sig"));
        assert_eq!(es[0].version.as_deref(), Some("Formal"));
        assert_eq!(es[0].body, "Best regards,");

        assert_eq!(es[1].trigger, "sig");
        assert_eq!(es[1].group_trigger, None);
        assert_eq!(es[1].version.as_deref(), Some("Casual"));
        assert_eq!(es[1].body, "Cheers,");

        assert_eq!(resolve_exact(&es, "sigf").len(), 1);
        assert_eq!(resolve_exact(&es, "sig").len(), 2);
    }

    #[test]
    fn strip_triggers_cleans_all_versions_and_ignores_code_fences() {
        let body = ";sig\n\n## Formal\n;sigf\nBest regards,\n\n## Code\n;sigc\n```sh\n;keep\n## keep\n```\n";
        assert_eq!(
            strip_triggers(body),
            "## Formal\nBest regards,\n\n## Code\n```sh\n;keep\n## keep\n```"
        );
    }

    #[test]
    fn interactive_blanks_detection() {
        assert!(!has_interactive_blanks("Plain text {{today}} and {{clipboard}} and \\{{literal}}"));
        assert!(has_interactive_blanks("Hi {{name}},"));
        assert!(has_interactive_blanks("Tone: {{tone: formal / casual}}"));
        assert!(has_interactive_blanks("When: {{when|Monday}}"));
        assert!(has_interactive_blanks("Quote: {{selection}}"));
    }
}
