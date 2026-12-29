use crate::rules::Outcome;
use crate::set;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

const ONCE_LASTS: Duration = Duration::from_secs(24 * 60 * 60);
const SETUP_PARTS: [&str; 6] = ["", "skills", "hooks", "commands", "agents", "rules"];
const SETUP_FOLDERS: [&str; 3] = [".agents", ".claude", ".codex"];
const SAME_FILE_LEVELS: usize = 2;
const SAME_FILE_MAX_BYTES: u64 = 1024 * 1024;
const GLOB: [char; 5] = ['*', '?', '[', '{', '$'];

#[derive(Deserialize)]
struct Call {
    cwd: PathBuf,
    #[serde(default)]
    tool_name: String,
    tool_input: Input,
}

#[derive(Deserialize)]
struct Input {
    file_path: Option<String>,
    notebook_path: Option<String>,
    command: Option<String>,
    path: Option<String>,
    pattern: Option<String>,
}

#[derive(Deserialize)]
struct Settings {
    #[serde(default)]
    titans: BTreeMap<String, Titan>,
    #[serde(default)]
    projects: BTreeMap<String, Project>,
}

#[derive(Default, Deserialize)]
struct Titan {
    name: Option<String>,
    #[serde(default)]
    folders: Vec<String>,
    #[serde(rename = "polis")]
    polis_before: Option<String>,
}

#[derive(Deserialize)]
struct Project {
    repo: Option<String>,
    #[serde(default)]
    titans: Vec<String>,
}

struct Agent {
    titan: String,
    actor: String,
    folder_owner_let_in: Option<PathBuf>,
    user: PathBuf,
    home: PathBuf,
    logins: Vec<PathBuf>,
    /// Where Othrys is installed. It sends agents to its own skills there.
    app: Option<PathBuf>,
}

impl Agent {
    fn from_environment() -> Option<Self> {
        Some(Self {
            titan: set("OTHRYS_TITAN")?,
            actor: set("OTHRYS_ACTOR")?,
            folder_owner_let_in: set("OTHRYS_OPEN_FOLDER").map(PathBuf::from),
            user: set("HOME")?.into(),
            home: set("OTHRYS_HOME")?.into(),
            logins: ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]
                .iter()
                .filter_map(|name| set(name).map(PathBuf::from))
                .collect(),
            app: std::env::args().nth(3).map(PathBuf::from),
        })
    }
}

pub fn check(payload: &[u8]) -> Outcome {
    Agent::from_environment()
        .and_then(|agent| refusal(payload, &agent))
        .map_or(Outcome::Nothing, Outcome::Block)
}

fn refusal(payload: &[u8], agent: &Agent) -> Option<String> {
    let user = &agent.user;
    let call: Call = serde_json::from_slice(payload).ok()?;
    let settings: Settings =
        serde_json::from_slice(&fs::read(agent.home.join("settings.json")).ok()?).ok()?;
    let nothing = Titan::default();
    let own = settings.titans.get(&agent.titan).unwrap_or(&nothing);
    let mut own_folders = real_folders(own, user);
    own_folders.extend(
        agent
            .folder_owner_let_in
            .clone()
            .into_iter()
            .flat_map(with_real_path),
    );
    let foreign: Vec<(&String, PathBuf)> = settings
        .titans
        .iter()
        .filter(|(id, _)| **id != agent.titan)
        .flat_map(|(id, titan)| {
            real_folders(titan, user)
                .into_iter()
                .map(move |at| (id, at))
        })
        .collect();

    let opened = opened(&call, user);
    let refused = opened.iter().find_map(|path| {
        if holds(&own_folders, path) {
            return None;
        }
        let owners: Vec<&String> = foreign
            .iter()
            .filter(|(_, folder)| path.starts_with(folder))
            .map(|(titan, _)| *titan)
            .collect();
        let first = *owners.first()?;
        let let_in = owners
            .iter()
            .any(|titan| is_recent(&once_file(agent, titan)));
        (!let_in && !in_setup(path, agent)).then_some((path, first))
    });
    let Some((path, owner)) = refused else {
        return memory_warning_once(&opened, &settings, agent);
    };

    let once = once_file(agent, owner);
    fs::create_dir_all(once.parent()?).ok()?;
    let same = same_file(&named_files(&opened, path), &own_folders)
        .map(|file| format!("use the same file at {}, or ", file.display()))
        .unwrap_or_default();
    Some(format!(
        "{} belongs to the Titan {} and you work for {} ({}): {same}if the owner asked for it, run `touch '{}'` and repeat this call (it counts for a day), otherwise go on without it.",
        path.display(),
        name_of(owner, &settings),
        name_of(&agent.titan, &settings),
        own.folders.join(", "),
        once.display().to_string().replace('\'', "'\\''")
    ))
}

fn name_of<'a>(id: &'a String, settings: &'a Settings) -> &'a String {
    settings
        .titans
        .get(id)
        .and_then(|titan| titan.name.as_ref())
        .unwrap_or(id)
}

fn real_folders(titan: &Titan, user: &Path) -> Vec<PathBuf> {
    titan
        .folders
        .iter()
        .flat_map(|folder| with_real_path(absolute(folder, user, user)))
        .collect()
}

fn holds(folders: &[PathBuf], path: &Path) -> bool {
    folders.iter().any(|folder| path.starts_with(folder))
}

fn with_real_path(path: PathBuf) -> Vec<PathBuf> {
    let real = path.canonicalize().ok().filter(|real| *real != path);
    [Some(path), real].into_iter().flatten().collect()
}

fn is_recent(file: &Path) -> bool {
    fs::metadata(file)
        .and_then(|file| file.modified())
        .is_ok_and(|at| at.elapsed().is_ok_and(|age| age < ONCE_LASTS))
}

fn memory_warning_once(opened: &[PathBuf], settings: &Settings, agent: &Agent) -> Option<String> {
    let homes = with_real_path(agent.home.clone());
    let mut untold = foreign_memories(settings, agent);
    untold.retain(|(_, memory)| {
        let named = homes.iter().any(|home| opened.contains(&home.join(memory)));
        named && !is_recent(&once_file(agent, memory))
    });
    let (titan, memory) = untold.first()?;
    for (_, memory) in &untold {
        let told = once_file(agent, memory);
        fs::create_dir_all(told.parent()?).ok()?;
        fs::write(told, "").ok()?;
    }
    Some(format!(
        "{} is a memory of the Titan {} and you work for {}: use {}, or repeat this call if you mean this file.",
        agent.home.join(memory).display(),
        name_of(titan, settings),
        name_of(&agent.titan, settings),
        agent.home.join(titan_memory(&agent.titan)).display()
    ))
}

fn titan_memory(titan: &str) -> String {
    format!("titans/{titan}/memory.md")
}

fn foreign_memories<'a>(settings: &'a Settings, agent: &Agent) -> Vec<(&'a String, String)> {
    let own = &agent.titan;
    let polis_of = |titan: &'a Titan| titan.polis_before.as_deref().unwrap_or("shared");
    let own_polis = settings.titans.get(own).map(polis_of);
    let of_titans = settings.titans.keys().flat_map(|id| {
        [
            titan_memory(id),
            format!("hypnos/{id}/rules.md"),
            format!("memory/archive/titans/{id}.md"),
            "backups/before-titans.json".to_owned(),
        ]
        .map(|memory| (id, memory))
    });
    let before_titans = settings
        .titans
        .iter()
        .filter(|(_, titan)| Some(polis_of(titan)) != own_polis)
        .flat_map(|(id, titan)| {
            let polis = polis_of(titan);
            [
                format!("memory/poleis/{polis}.md"),
                format!("memory/archive/{polis}.md"),
            ]
            .map(|memory| (id, memory))
        });
    let of_projects = settings.projects.iter().filter_map(|(name, project)| {
        let titans = titans_of_project(project, settings, &agent.user);
        let first = *titans.first().filter(|_| !titans.contains(&own))?;
        let folder = project_folder_name(name);
        Some((first, format!("projects/{folder}/memory.md")))
    });
    of_titans
        .chain(before_titans)
        .chain(of_projects)
        .filter(|(titan, _)| *titan != own)
        .collect()
}

fn titans_of_project<'a>(
    project: &'a Project,
    settings: &'a Settings,
    user: &Path,
) -> Vec<&'a String> {
    let repo = project.repo.as_ref().map(|repo| absolute(repo, user, user));
    let of_its_folder = settings
        .titans
        .iter()
        .filter(|(_, titan)| {
            repo.as_ref()
                .is_some_and(|repo| holds(&real_folders(titan, user), repo))
        })
        .map(|(id, _)| id);
    let of_its_row = project
        .titans
        .iter()
        .filter(|id| settings.titans.contains_key(*id));
    of_its_folder.chain(of_its_row).collect()
}

// KEEP: must give the same name as `projectFolderName` in `apps/server/projects/folder-name.ts`, which names the folder on disk.
fn project_folder_name(name: &str) -> String {
    let words: Vec<String> = name
        .to_lowercase()
        .split(|letter: char| !letter.is_ascii_lowercase() && !letter.is_ascii_digit())
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect();
    if words.is_empty() {
        "project".to_owned()
    } else {
        words.join("-")
    }
}

fn named_files(opened: &[PathBuf], refused: &Path) -> Vec<PathBuf> {
    opened
        .iter()
        .filter(|path| path.starts_with(refused) && path.is_file())
        .cloned()
        .collect()
}

fn same_file(files: &[PathBuf], own_folders: &[PathBuf]) -> Option<PathBuf> {
    if files.is_empty() {
        return None;
    }
    let mut level = own_folders.to_vec();
    let mut folders = level.clone();
    for _ in 0..SAME_FILE_LEVELS {
        level = level
            .iter()
            .filter_map(|folder| fs::read_dir(folder).ok())
            .flat_map(|entries| entries.flatten())
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .map(|entry| entry.path())
            .collect();
        folders.extend(level.iter().cloned());
    }
    files.iter().find_map(|file| {
        let content = small_content(file)?;
        folders
            .iter()
            .map(|folder| folder.join(file.file_name().unwrap_or_default()))
            .find(|other| small_content(other).is_some_and(|other| other == content))
    })
}

fn small_content(file: &Path) -> Option<Vec<u8>> {
    let size = fs::metadata(file).ok().filter(|file| file.is_file())?.len();
    (size <= SAME_FILE_MAX_BYTES).then(|| fs::read(file).ok())?
}

fn once_file(agent: &Agent, subject: &str) -> PathBuf {
    let name = [&agent.titan, &agent.actor, subject]
        .iter()
        .map(|part| {
            part.bytes()
                .map(|byte| {
                    if byte.is_ascii_alphanumeric() {
                        char::from(byte).to_string()
                    } else {
                        format!("%{byte:02X}")
                    }
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("-");
    agent.home.join("runtime").join("titan-files").join(name)
}

fn opened(call: &Call, user: &Path) -> Vec<PathBuf> {
    let input = &call.tool_input;
    if let Some(command) = &input.command {
        return paths_in(command, &call.cwd, user);
    }
    let searched = input
        .path
        .as_ref()
        .map(|path| absolute(path, &call.cwd, user))
        .or_else(|| (call.tool_name == "Grep").then(|| call.cwd.clone()));
    let glob = input
        .pattern
        .as_ref()
        .filter(|_| call.tool_name == "Glob")
        .map(|pattern| {
            let folder = searched.as_deref().unwrap_or(&call.cwd);
            absolute(before_glob(pattern), folder, user)
        });
    [&input.file_path, &input.notebook_path]
        .into_iter()
        .flatten()
        .map(|path| absolute(path, &call.cwd, user))
        .chain(searched)
        .chain(glob)
        .collect()
}

fn before_glob(path: &str) -> &str {
    path.split(GLOB).next().unwrap_or_default()
}

/// Expands `~` and takes `.` and `..` out without following links: a path through a link in the
/// agent's own setup stays the path it was asked for.
fn absolute(path: &str, cwd: &Path, user: &Path) -> PathBuf {
    let path = match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => {
            user.join(rest.trim_start_matches('/'))
        }
        _ => cwd.join(path),
    };
    let mut clean = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                clean.pop();
            }
            part => clean.push(part),
        }
    }
    clean
}

/// Harnesses also name a linked instruction or skill by its real path, so what the setup folders
/// and the home's dotfiles link to is the agent's own setup too.
fn in_setup(path: &Path, agent: &Agent) -> bool {
    let user = &agent.user;
    if agent.app.as_ref().is_some_and(|app| path.starts_with(app)) {
        return true;
    }
    let Ok(real) = path.canonicalize() else {
        return false;
    };
    SETUP_FOLDERS
        .iter()
        .map(|name| user.join(name))
        .chain(agent.logins.iter().cloned())
        .flat_map(|folder| SETUP_PARTS.map(|part| folder.join(part)))
        .chain([user.clone()])
        .filter_map(|folder| fs::read_dir(folder).ok())
        .flat_map(|entries| entries.flatten())
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_symlink()))
        .filter(|entry| {
            entry.path().parent() != Some(user.as_path())
                || entry.file_name().as_encoded_bytes()[0] == b'.'
        })
        .map(|entry| entry.path())
        .chain(agent.app.clone())
        .filter_map(|target| target.canonicalize().ok())
        .any(|target| real.starts_with(target))
}

/// Quoted text with spaces is a path only as a whole, heredocs are scripts, and an `othrys`
/// command names folders without opening them.
fn paths_in(command: &str, cwd: &Path, user: &Path) -> Vec<PathBuf> {
    let command = without_heredocs(command);
    let mut paths = Vec::new();
    let mut cwd = cwd.to_owned();
    let mut outer = Vec::new();
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut quoted_space = false;
    let mut letters = command.chars().chain(['\n']);
    while let Some(letter) = letters.next() {
        if let Some(open) = quote {
            if letter == open {
                quote = None;
            } else {
                quoted_space |= letter.is_whitespace();
                word.push(letter);
            }
            continue;
        }
        match letter {
            '"' | '\'' => quote = Some(letter),
            '\\' => word.extend(letters.next().filter(|next| *next != '\n')),
            _ if letter.is_whitespace() || ";|&()<>`".contains(letter) => {
                if !word.is_empty() {
                    let named = path_part(&word);
                    words.push(if quoted_space {
                        named
                    } else {
                        before_glob(&named).to_owned()
                    });
                }
                word.clear();
                quoted_space = false;
                if "\n;|&()`".contains(letter) {
                    cwd = next_folder(&words, cwd, user, &mut paths);
                    words.clear();
                }
                match letter {
                    '(' => outer.push(cwd.clone()),
                    ')' => cwd = outer.pop().unwrap_or(cwd),
                    _ => {}
                }
            }
            _ => word.push(letter),
        }
    }
    paths.retain(|path| path.exists());
    paths
}

fn next_folder(words: &[String], cwd: PathBuf, user: &Path, paths: &mut Vec<PathBuf>) -> PathBuf {
    let Some((program, arguments)) = words.split_first() else {
        return cwd;
    };
    if program == "othrys" {
        return cwd;
    }
    let named = |word: &String| absolute(word, &cwd, user);
    paths.extend(words.iter().filter(|word| !word.is_empty()).map(named));
    if program != "cd" {
        return cwd;
    }
    if arguments.is_empty() {
        return user.to_owned();
    }
    let folder = arguments.iter().map(named).find(|path| path.is_dir());
    folder.unwrap_or(cwd)
}

fn path_part(word: &str) -> String {
    let value = word
        .split_once('=')
        .map(|(_, value)| value)
        .filter(|value| value.starts_with(['/', '~', '$']))
        .unwrap_or(word);
    for home in ["$HOME", "${HOME}"] {
        if let Some(rest) = value.strip_prefix(home) {
            return format!("~{rest}");
        }
    }
    value.to_owned()
}

fn without_heredocs(command: &str) -> String {
    let mut kept = String::new();
    let mut end: Option<String> = None;
    for line in command.lines() {
        if let Some(tag) = &end {
            if line.trim() == tag {
                end = None;
            }
            continue;
        }
        kept.push_str(line);
        kept.push('\n');
        end = line.split_once("<<").and_then(|(_, rest)| {
            let tag = rest.trim_start_matches('-').trim_start();
            let tag = tag.trim_start_matches(['"', '\'', '\\']);
            let tag: String = tag
                .chars()
                .take_while(|letter| letter.is_alphanumeric() || *letter == '_')
                .collect();
            (!tag.is_empty() && !rest.starts_with('<')).then_some(tag)
        });
    }
    kept
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static HOMES: AtomicUsize = AtomicUsize::new(0);

    fn work_agent() -> Agent {
        let number = HOMES.fetch_add(1, Ordering::Relaxed);
        let user =
            std::env::temp_dir().join(format!("titan-files-{}-{number}", std::process::id()));
        for folder in [
            "projects/app",
            "projects/dev/skills/commit",
            "projects/my app",
            "granted/api",
            ".claude/skills",
            ".agents",
            ".othrys",
        ] {
            fs::create_dir_all(user.join(folder)).unwrap();
        }
        for file in [
            "projects/app/a.txt",
            "projects/dev/AGENTS.md",
            "projects/dev/other.md",
            "projects/dev/skills/commit/SKILL.md",
            "projects/my app/a.txt",
            "granted/api/a.txt",
        ] {
            fs::write(user.join(file), "x").unwrap();
        }
        let link = user.with_extension("link");
        symlink(&user, &link).unwrap();
        let user = link;
        fs::write(
            user.join(".othrys/settings.json"),
            r#"{"titans":{"home":{"name":"Hestia","folders":["~/projects"]},"work":{"name":"Hades","folders":["~/granted"]}}}"#,
        )
        .unwrap();
        Agent {
            titan: "work".into(),
            actor: "worker:task-1".into(),
            folder_owner_let_in: None,
            home: user.join(".othrys"),
            logins: Vec::new(),
            app: None,
            user,
        }
    }

    fn file(agent: &Agent, path: &str) -> Option<String> {
        let path = path.replace('~', agent.user.to_str().unwrap());
        let call = serde_json::json!({"cwd": agent.user.join("granted"), "tool_input": {"file_path": path}});
        refusal(call.to_string().as_bytes(), agent)
    }

    fn search(agent: &Agent, tool: &str, input: serde_json::Value) -> Option<String> {
        let call = serde_json::json!({"cwd": agent.user.join("granted"), "tool_name": tool, "tool_input": input});
        refusal(call.to_string().as_bytes(), agent)
    }

    fn command(agent: &Agent, command: &str) -> Option<String> {
        let command = command.replace("<user>", agent.user.to_str().unwrap());
        let call = serde_json::json!({"cwd": agent.user.join("granted"), "tool_input": {"command": command}});
        refusal(call.to_string().as_bytes(), agent)
    }

    #[test]
    fn refuses_a_file_of_another_titan_and_leaves_every_other_file_alone() {
        let agent = work_agent();
        let refused = file(&agent, "~/projects/app/a.txt").unwrap();
        assert!(refused.contains("belongs to the Titan Hestia and you work for Hades"));
        assert!(refused.contains("if the owner asked for it, run `touch "));
        assert!(file(&agent, "~/projects/app/new.txt").is_some());
        assert!(file(&agent, "~/projects/new/folder/a.txt").is_some());
        for path in [
            "~/granted/api/a.txt",
            "~/.othrys/settings.json",
            "~/.zshrc",
            "/tmp/x",
            "~/projects-old/a.txt",
        ] {
            assert_eq!(file(&agent, path), None, "{path}");
        }
    }

    #[test]
    fn files_reached_through_the_agents_own_setup_stay_free_by_link_and_by_real_path() {
        let mut agent = work_agent();
        let dev = agent.user.join("projects/dev");
        symlink(dev.join("AGENTS.md"), agent.user.join(".agents/AGENTS.md")).unwrap();
        symlink(
            dev.join("skills/commit"),
            agent.user.join(".claude/skills/commit"),
        )
        .unwrap();
        for path in [
            "~/.agents/AGENTS.md",
            "~/projects/dev/AGENTS.md",
            "~/.claude/skills/commit/SKILL.md",
            "~/projects/dev/skills/commit/SKILL.md",
        ] {
            assert_eq!(file(&agent, path), None, "{path}");
        }
        assert_eq!(command(&agent, "cat ~/projects/dev/AGENTS.md"), None);
        let installed = "~/projects/app/a.txt";
        assert!(file(&agent, installed).is_some());
        agent.app = Some(agent.user.join("projects/app"));
        assert_eq!(file(&agent, installed), None);
        assert_eq!(file(&agent, "~/projects/app/new/folder/file"), None);
        assert!(file(&agent, "~/projects/dev/other.md").is_some());
    }

    #[test]
    fn a_command_is_refused_for_a_path_it_names_and_not_for_text_about_one() {
        let agent = work_agent();
        let setup = agent.user.join("projects/dev/AGENTS.md");
        symlink(&setup, agent.user.join(".agents/AGENTS.md")).unwrap();
        fs::create_dir_all(agent.user.join("granted/cd")).unwrap();
        assert!(command(&agent, "cat ~/projects/dev/AGENTS.md ~/projects/app/a.txt").is_some());
        for text in [
            "cat ~/projects/app/a.txt",
            "cd $HOME/projects/app && ls",
            "P=<user>/projects/app/a.txt; wc -l \"$P\"",
            "grep -rn x \"<user>/projects/app\" | head",
            "ls ~/projects/*",
            "cat ../projects/app/a.txt",
            "cat \"<user>/projects/my app/a.txt\"",
            "cat ~/projects/my\\ app/a.txt",
            "cd ~ && cat projects/app/a.txt",
            "cd && cat projects/app/a.txt",
            "cd ../projects && cat app/a.txt",
            "cd ~; ls projects",
            "(cd ~/.othrys && ls); cat ../projects/app/a.txt",
        ] {
            assert!(command(&agent, text).is_some(), "{text}");
        }
        for text in [
            "cat api/a.txt",
            "git commit -m \"move it out of ~/projects/app soon\"",
            "cat <<'E' >note.md\nsee ~/projects/app/a.txt\nE",
            "git commit -m \"~/projects/app is where it was\"",
            "grep -o '<user>/projects/app/[^ ,]*' api/a.txt",
            "othrys task create --folder ~/projects/app --title x",
            "cd ~ && othrys task create --folder projects/app",
            "(cd ~ && ls); ls projects",
            "ls ~/.othrys/projects ~/projects-old",
            "cat ~/projects/gone 2>/dev/null",
            "echo \"unclosed ~/projects/app",
        ] {
            assert_eq!(command(&agent, text), None, "{text}");
        }
    }

    #[test]
    fn a_search_is_refused_for_the_folder_it_looks_in_and_not_for_the_text_it_looks_for() {
        let agent = work_agent();
        let theirs = agent.user.join("projects/app");
        let ours = agent.user.join("granted/api");
        for (tool, input) in [
            ("Grep", serde_json::json!({"pattern": "x", "path": theirs})),
            (
                "Glob",
                serde_json::json!({"pattern": "*.txt", "path": "../projects"}),
            ),
            (
                "Glob",
                serde_json::json!({"pattern": theirs.join("**/*.txt")}),
            ),
            (
                "Glob",
                serde_json::json!({"pattern": "projects/*", "path": agent.user}),
            ),
        ] {
            assert!(search(&agent, tool, input.clone()).is_some(), "{input}");
        }
        for (tool, input) in [
            ("Grep", serde_json::json!({"pattern": theirs})),
            ("Grep", serde_json::json!({"pattern": theirs, "path": ours})),
            ("Glob", serde_json::json!({"pattern": "**/*.txt"})),
            (
                "Glob",
                serde_json::json!({"pattern": "*.txt", "path": ours}),
            ),
        ] {
            assert_eq!(search(&agent, tool, input.clone()), None, "{input}");
        }
        let call =
            serde_json::json!({"cwd": theirs, "tool_name": "Grep", "tool_input": {"pattern": "x"}});
        assert!(refusal(call.to_string().as_bytes(), &agent).is_some());
    }

    #[test]
    fn a_refusal_names_the_same_file_in_the_agents_own_folders() {
        let agent = work_agent();
        let theirs = agent.user.join("projects/app/run.sh");
        let ours = agent.user.join("granted/api/scripts/run.sh");
        let hint = format!("use the same file at {}", ours.display());
        fs::write(&theirs, "echo run").unwrap();
        let refused = file(&agent, "~/projects/app/run.sh").unwrap();
        assert!(refused.contains("you work for Hades (~/granted): if the owner"));

        fs::create_dir_all(ours.parent().unwrap()).unwrap();
        fs::write(&ours, "echo run").unwrap();
        assert!(file(&agent, "~/projects/app/run.sh")
            .unwrap()
            .contains(&hint));
        for text in [
            "~/projects/app/run.sh 'select 1'",
            "cd ~/projects/app; (./run.sh 'select 1') | head",
        ] {
            assert!(command(&agent, text).unwrap().contains(&hint), "{text}");
        }
        assert!(!command(&agent, "ls ~/projects/app")
            .unwrap()
            .contains("same file"));

        fs::write(&ours, "echo another").unwrap();
        assert!(!file(&agent, "~/projects/app/run.sh")
            .unwrap()
            .contains("same file"));

        fs::write(&theirs, "").unwrap();
        fs::write(&ours, "").unwrap();
        assert!(file(&agent, "~/projects/app/run.sh")
            .unwrap()
            .contains(&hint));
    }

    #[test]
    fn the_owners_word_opens_the_other_titans_files_to_that_agent_for_a_day() {
        let mut agent = work_agent();
        assert!(file(&agent, "~/projects/app/a.txt").is_some());
        let once = once_file(&agent, "home");
        fs::write(&once, "").unwrap();
        assert_eq!(file(&agent, "~/projects/app/a.txt"), None);
        let yesterday = std::time::SystemTime::now() - ONCE_LASTS - Duration::from_secs(1);
        fs::File::options()
            .write(true)
            .open(&once)
            .unwrap()
            .set_modified(yesterday)
            .unwrap();
        assert!(file(&agent, "~/projects/app/a.txt").is_some());
        fs::write(&once, "").unwrap();
        fs::File::options()
            .write(true)
            .open(&once)
            .unwrap()
            .set_modified(std::time::SystemTime::now())
            .unwrap();
        agent.actor = "worker:task-2".into();
        assert!(file(&agent, "~/projects/app/a.txt").is_some());
        agent.actor = "worker-task-1".into();
        assert!(file(&agent, "~/projects/app/a.txt").is_some());
    }

    #[test]
    fn a_memory_of_another_titan_stops_the_first_call_and_the_repeated_one_goes_on() {
        let mut agent = work_agent();
        fs::write(
            agent.home.join("settings.json"),
            r#"{
                "titans":{
                    "work":{"name":"Hades","folders":["~/granted"],"polis":"office"},
                    "side":{"folders":["~/granted"],"polis":"office"},
                    "home":{"name":"Hestia","folders":["~/projects"],"polis":"personal"},
                    "free":{}
                },
                "projects":{
                    "My App":{"repo":"~/projects/app","titans":["home"]},
                    "api":{"repo":"~/granted/api","titans":["side"]},
                    "both":{"repo":"~/projects/dev","titans":["work"]},
                    "nobody":{"titans":[]}
                }
            }"#,
        )
        .unwrap();
        let theirs = [
            "titans/home/memory.md",
            "hypnos/home/rules.md",
            "titans/side/memory.md",
            "titans/free/memory.md",
            "memory/archive/titans/home.md",
            "memory/poleis/personal.md",
            "memory/archive/personal.md",
            "backups/before-titans.json",
            "projects/my-app/memory.md",
        ];
        let ours = [
            "memory/owner.md",
            "memory/workers.md",
            "memory/archive.md",
            "memory/archive/titans/work.md",
            "memory/poleis/office.md",
            "memory/archive/office.md",
            "titans/work/memory.md",
            "hypnos/work/rules.md",
            "hypnos/home/records.log",
            "hypnos/home/rules.md.backup",
            "projects/api/memory.md",
            "projects/both/memory.md",
            "projects/nobody/memory.md",
            "projects/my-app/tasks/one/state.md",
        ];
        for path in theirs.iter().chain(&ours) {
            let path = agent.home.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "x").unwrap();
        }
        for path in ours {
            assert_eq!(file(&agent, &format!("~/.othrys/{path}")), None, "{path}");
        }
        let instead = agent.home.join("titans/work/memory.md");
        let instead = format!("use {}, or repeat this call", instead.display());
        for path in theirs {
            let told = file(&agent, &format!("~/.othrys/{path}")).unwrap();
            assert!(told.contains("is a memory of the Titan "), "{told}");
            assert!(told.contains(&instead), "{told}");
            assert_eq!(file(&agent, &format!("~/.othrys/{path}")), None, "{path}");
        }

        agent.actor = "worker:task-2".into();
        let both = "cat ~/.othrys/titans/home/memory.md ~/.othrys/projects/my-app/memory.md";
        assert!(command(&agent, both).is_some());
        assert_eq!(command(&agent, both), None);
        fs::remove_file(agent.home.join(theirs[0])).unwrap();
        let by_real_path = agent.home.canonicalize().unwrap().join(theirs[0]);
        agent.actor = "worker:task-4".into();
        assert!(file(&agent, by_real_path.to_str().unwrap()).is_some());
        assert_eq!(file(&agent, by_real_path.to_str().unwrap()), None);

        agent.actor = "worker:task-3".into();
        fs::remove_dir_all(agent.home.join("runtime")).unwrap();
        fs::write(agent.home.join("runtime"), "no folder").unwrap();
        assert_eq!(file(&agent, "~/.othrys/titans/home/memory.md"), None);
    }

    #[test]
    fn the_copy_of_all_memories_is_warned_about_also_between_titans_of_one_polis() {
        let agent = work_agent();
        fs::write(
            agent.home.join("settings.json"),
            r#"{"titans":{"work":{"polis":"office"},"side":{"polis":"office"}}}"#,
        )
        .unwrap();
        let copy = agent.home.join("backups/before-titans.json");
        fs::create_dir_all(copy.parent().unwrap()).unwrap();
        fs::write(copy, "x").unwrap();
        let told = file(&agent, "~/.othrys/backups/before-titans.json").unwrap();
        assert!(told.contains("is a memory of the Titan "), "{told}");
    }

    #[test]
    fn a_folder_two_titans_have_is_open_to_both_and_the_folder_around_it_is_not() {
        let agent = work_agent();
        fs::write(
            agent.home.join("settings.json"),
            r#"{"titans":{"home":{"folders":["~/projects"]},"work":{"folders":["~/granted","~/projects/app"]}}}"#,
        )
        .unwrap();
        assert_eq!(file(&agent, "~/projects/app/a.txt"), None);
        assert_eq!(command(&agent, "cat ~/projects/app/a.txt"), None);
        assert!(file(&agent, "~/projects/dev/other.md").is_some());
        assert!(command(&agent, "cat ~/projects/app/a.txt ~/projects/dev/other.md").is_some());
    }

    #[test]
    fn a_worker_let_into_one_folder_of_another_titan_opens_that_folder_only() {
        let mut agent = work_agent();
        agent.folder_owner_let_in = Some(agent.user.join("projects/app"));
        assert_eq!(file(&agent, "~/projects/app/a.txt"), None);
        assert!(file(&agent, "~/projects/dev/other.md").is_some());
    }

    #[test]
    fn permission_for_one_titan_does_not_allow_another_in_the_same_command() {
        let agent = work_agent();
        fs::create_dir_all(agent.user.join("third")).unwrap();
        fs::write(agent.user.join("third/file"), "third").unwrap();
        fs::write(
            agent.home.join("settings.json"),
            r#"{"titans":{"home":{"folders":["~/projects"]},"work":{"folders":["~/granted"]},"third":{"folders":["~/third"]}}}"#,
        )
        .unwrap();
        fs::create_dir_all(agent.home.join("runtime/titan-files")).unwrap();
        fs::write(once_file(&agent, "home"), "").unwrap();
        let refused = command(&agent, "cat ~/projects/app/a.txt ~/third/file").unwrap();
        assert!(refused.contains("belongs to the Titan third"));
    }

    #[test]
    fn whatever_is_unclear_lets_the_agent_go_on() {
        let mut agent = work_agent();
        assert_eq!(refusal(b"not json", &agent), None);
        assert_eq!(refusal(br#"{"cwd":"/","tool_input":{}}"#, &agent), None);
        agent.titan = "home".into();
        assert_eq!(file(&agent, "~/projects/app/a.txt"), None);
        agent.titan = "work".into();
        fs::write(agent.home.join("settings.json"), "{").unwrap();
        assert_eq!(file(&agent, "~/projects/app/a.txt"), None);
    }
}
