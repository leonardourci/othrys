use crate::rules::Outcome;
use crate::set;
use serde::Deserialize;
use std::collections::HashMap;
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
    poleis: HashMap<String, Polis>,
    #[serde(default)]
    titans: HashMap<String, Titan>,
    #[serde(default)]
    projects: HashMap<String, Project>,
}

#[derive(Deserialize)]
struct Polis {
    folders: Vec<String>,
}

#[derive(Deserialize)]
struct Titan {
    polis: Option<String>,
}

#[derive(Deserialize)]
struct Project {
    repo: Option<String>,
    #[serde(default)]
    titans: Vec<String>,
    #[serde(default)]
    poleis: Vec<String>,
}

struct Agent {
    polis: String,
    titan: String,
    actor: String,
    is_titan: bool,
    user: PathBuf,
    home: PathBuf,
    logins: Vec<PathBuf>,
    /// Where Othrys is installed. It sends agents to its own skills there.
    app: Option<PathBuf>,
}

impl Agent {
    fn from_environment() -> Option<Self> {
        Some(Self {
            polis: set("OTHRYS_POLIS")?,
            titan: set("OTHRYS_TITAN")?,
            actor: set("OTHRYS_ACTOR")?,
            is_titan: set("OTHRYS_HOSTED")? == "titan",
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
    let Agent {
        polis: own,
        user,
        home,
        ..
    } = agent;
    let call: Call = serde_json::from_slice(payload).ok()?;
    let settings: Settings =
        serde_json::from_slice(&fs::read(home.join("settings.json")).ok()?).ok()?;
    let own_folders = &settings.poleis.get(own)?.folders;
    if titan_moved_to_another_polis(&settings, agent) {
        return None;
    }

    let mut foreign = folders_of_poleis(&settings, user);
    foreign.retain(|(name, _)| *name != own);
    let shared = shared_projects(&settings, agent);

    let opened = opened(&call, user);
    let refused = opened.iter().find_map(|path| {
        if shared.iter().any(|repo| path.starts_with(repo)) {
            return None;
        }
        let (polis, _) = foreign
            .iter()
            .find(|(_, folder)| path.starts_with(folder))?;
        let once = once_file(agent, polis);
        (!is_recent(&once) && !in_setup(path, agent)).then(|| (path, (*polis).clone()))
    });
    let Some((path, polis)) = refused else {
        return memory_warning_once(&opened, &settings, agent);
    };

    let once = once_file(agent, &polis);
    fs::create_dir_all(once.parent()?).ok()?;
    let same = same_file(&named_files(&opened, path), own_folders, user)
        .map(|file| format!("use the same file at {}, or ", file.display()))
        .unwrap_or_default();
    Some(format!(
        "{} belongs to the polis {polis} and you work in {own} ({}): {same}if the owner asked for it, run `touch '{}'` and repeat this call (it counts for a day), otherwise go on without it.",
        path.display(),
        own_folders.join(", "),
        once.display().to_string().replace('\'', "'\\''")
    ))
}

fn folders_of_poleis<'a>(settings: &'a Settings, user: &Path) -> Vec<(&'a String, PathBuf)> {
    settings
        .poleis
        .iter()
        .flat_map(|(name, polis)| polis.folders.iter().map(move |folder| (name, folder)))
        .flat_map(|(name, folder)| {
            with_real_path(absolute(folder, user, user))
                .into_iter()
                .map(move |folder| (name, folder))
        })
        .collect()
}

fn shared_projects(settings: &Settings, agent: &Agent) -> Vec<PathBuf> {
    settings
        .projects
        .values()
        .filter(|project| project.poleis.contains(&agent.polis))
        .filter_map(|project| project.repo.as_ref())
        .flat_map(|repo| with_real_path(absolute(repo, &agent.user, &agent.user)))
        .collect()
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
    let (polis, memory) = untold.first()?;
    for (_, memory) in &untold {
        let told = once_file(agent, memory);
        fs::create_dir_all(told.parent()?).ok()?;
        fs::write(told, "").ok()?;
    }
    let own = &agent.polis;
    Some(format!(
        "{} is a memory of the polis {polis} and you work in {own}: use {}, or repeat this call if you mean this file.",
        agent.home.join(memory).display(),
        agent.home.join(polis_memory(own)).display()
    ))
}

fn polis_memory(polis: &str) -> String {
    format!("memory/poleis/{polis}.md")
}

fn foreign_memories<'a>(settings: &'a Settings, agent: &Agent) -> Vec<(&'a String, String)> {
    let own = &agent.polis;
    let folders = folders_of_poleis(settings, &agent.user);
    let of_poleis = settings
        .poleis
        .keys()
        .map(|polis| (polis, polis_memory(polis)));
    let archives = settings
        .poleis
        .keys()
        .map(|polis| (polis, format!("memory/archive/{polis}.md")));
    let of_titans = settings.titans.iter().filter_map(|(id, titan)| {
        let polis = titan.polis.as_ref()?;
        Some((polis, format!("titans/{id}/memory.md")))
    });
    let of_projects = settings.projects.iter().filter_map(|(name, project)| {
        let poleis = poleis_of_project(project, settings, &folders, &agent.user);
        let shared_with_us = poleis.contains(&own);
        let polis = poleis.into_iter().next().filter(|_| !shared_with_us)?;
        let folder = project_folder_name(name);
        Some((polis, format!("projects/{folder}/memory.md")))
    });
    of_poleis
        .chain(archives)
        .chain(of_titans)
        .chain(of_projects)
        .filter(|(polis, _)| *polis != own)
        .collect()
}

fn poleis_of_project<'a>(
    project: &'a Project,
    settings: &'a Settings,
    folders: &[(&'a String, PathBuf)],
    user: &Path,
) -> Vec<&'a String> {
    let attached: Vec<&String> = project
        .poleis
        .iter()
        .filter(|polis| settings.poleis.contains_key(*polis))
        .collect();
    if !attached.is_empty() {
        return attached;
    }
    let repo = project.repo.as_ref().map(|repo| absolute(repo, user, user));
    let of_its_folder = folders
        .iter()
        .filter(|(_, folder)| repo.as_ref().is_some_and(|repo| repo.starts_with(folder)))
        .map(|(polis, _)| *polis);
    let of_its_titans = project
        .titans
        .iter()
        .filter_map(|id| settings.titans.get(id)?.polis.as_ref());
    of_its_folder.chain(of_its_titans).collect()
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

fn same_file(files: &[PathBuf], own_folders: &[String], user: &Path) -> Option<PathBuf> {
    if files.is_empty() {
        return None;
    }
    let mut level: Vec<PathBuf> = own_folders
        .iter()
        .map(|folder| absolute(folder, user, user))
        .collect();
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

fn titan_moved_to_another_polis(settings: &Settings, agent: &Agent) -> bool {
    let now = settings.titans.get(&agent.titan);
    let now = now.and_then(|titan| titan.polis.as_ref());
    agent.is_titan && now.is_some_and(|polis| *polis != agent.polis)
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
    agent.home.join("runtime").join("polis").join(name)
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
        let user = std::env::temp_dir().join(format!("polis-{}-{number}", std::process::id()));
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
            r#"{"poleis":{"personal":{"folders":["~/projects"]},"work":{"folders":["~/granted"]}},"titans":{"t":{"polis":"work"}}}"#,
        )
        .unwrap();
        Agent {
            polis: "work".into(),
            titan: "t".into(),
            actor: "worker:task-1".into(),
            is_titan: false,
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
    fn refuses_a_file_of_another_polis_and_leaves_every_other_file_alone() {
        let agent = work_agent();
        let refused = file(&agent, "~/projects/app/a.txt").unwrap();
        assert!(refused.contains("belongs to the polis personal and you work in work"));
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
    fn a_refusal_names_the_same_file_in_the_agents_own_polis() {
        let agent = work_agent();
        let theirs = agent.user.join("projects/app/run.sh");
        let ours = agent.user.join("granted/api/scripts/run.sh");
        let hint = format!("use the same file at {}", ours.display());
        fs::write(&theirs, "echo run").unwrap();
        let refused = file(&agent, "~/projects/app/run.sh").unwrap();
        assert!(refused.contains("you work in work (~/granted): if the owner"));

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
    fn the_owners_word_opens_the_other_polis_to_that_agent_for_a_day() {
        let mut agent = work_agent();
        assert!(file(&agent, "~/projects/app/a.txt").is_some());
        let once = once_file(&agent, "personal");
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
    fn a_memory_of_another_polis_stops_the_first_call_and_the_repeated_one_goes_on() {
        let mut agent = work_agent();
        fs::write(
            agent.home.join("settings.json"),
            r#"{
                "poleis":{"personal":{"folders":["~/projects"]},"work":{"folders":["~/granted"]}},
                "titans":{"t":{"polis":"work"},"p":{"polis":"personal"},"free":{}},
                "projects":{
                    "My App":{"repo":"~/projects/app","titans":["p"]},
                    "api":{"repo":"~/granted/api","titans":["t"]},
                    "both":{"repo":"~/projects/dev","titans":["t"]},
                    "nobody":{"titans":[]}
                }
            }"#,
        )
        .unwrap();
        let theirs = [
            "memory/poleis/personal.md",
            "memory/archive/personal.md",
            "titans/p/memory.md",
            "projects/my-app/memory.md",
        ];
        let ours = [
            "memory/owner.md",
            "memory/workers.md",
            "memory/poleis/work.md",
            "memory/archive.md",
            "memory/archive/work.md",
            "titans/t/memory.md",
            "titans/free/memory.md",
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
        let instead = agent.home.join("memory/poleis/work.md");
        let instead = format!("use {}, or repeat this call", instead.display());
        for path in theirs {
            let told = file(&agent, &format!("~/.othrys/{path}")).unwrap();
            assert!(told.contains("is a memory of the polis personal"), "{told}");
            assert!(told.contains(&instead), "{told}");
            assert_eq!(file(&agent, &format!("~/.othrys/{path}")), None, "{path}");
        }

        agent.actor = "worker:task-2".into();
        let both = "cat ~/.othrys/titans/p/memory.md ~/.othrys/projects/my-app/memory.md";
        assert!(command(&agent, both).is_some());
        assert_eq!(command(&agent, both), None);
        fs::remove_file(agent.home.join(theirs[0])).unwrap();
        let by_real_path = agent.home.canonicalize().unwrap().join(theirs[0]);
        assert!(file(&agent, by_real_path.to_str().unwrap()).is_some());
        assert_eq!(file(&agent, by_real_path.to_str().unwrap()), None);

        agent.actor = "worker:task-3".into();
        fs::remove_dir_all(agent.home.join("runtime")).unwrap();
        fs::write(agent.home.join("runtime"), "no folder").unwrap();
        assert_eq!(file(&agent, "~/.othrys/titans/p/memory.md"), None);
    }

    #[test]
    fn a_project_attached_to_both_poleis_is_open_to_both_and_the_folder_around_it_is_not() {
        let agent = work_agent();
        fs::write(
            agent.home.join("settings.json"),
            r#"{
                "poleis":{"personal":{"folders":["~/projects"]},"work":{"folders":["~/granted"]}},
                "titans":{"p":{"polis":"personal"}},
                "projects":{
                    "app":{"repo":"~/projects/app","titans":["p"],"poleis":["personal","work"]},
                    "dev":{"repo":"~/projects/dev","titans":["p"],"poleis":["personal"]}
                }
            }"#,
        )
        .unwrap();
        for path in ["~/projects/app/a.txt", "~/.othrys/projects/app/memory.md"] {
            assert_eq!(file(&agent, path), None, "{path}");
        }
        assert_eq!(command(&agent, "cat ~/projects/app/a.txt"), None);
        for path in [
            "~/projects/dev/other.md",
            "~/.othrys/projects/dev/memory.md",
        ] {
            assert!(file(&agent, path).is_some(), "{path}");
        }
        assert!(command(&agent, "cat ~/projects/app/a.txt ~/projects/dev/other.md").is_some());
    }

    #[test]
    fn permission_for_one_polis_does_not_allow_another_in_the_same_command() {
        let agent = work_agent();
        fs::create_dir_all(agent.user.join("third")).unwrap();
        fs::write(agent.user.join("third/file"), "third").unwrap();
        fs::write(
            agent.home.join("settings.json"),
            r#"{"poleis":{"personal":{"folders":["~/projects"]},"work":{"folders":["~/granted"]},"third":{"folders":["~/third"]}}}"#,
        )
        .unwrap();
        fs::create_dir_all(agent.home.join("runtime/polis")).unwrap();
        fs::write(once_file(&agent, "personal"), "").unwrap();
        let refused = command(&agent, "cat ~/projects/app/a.txt ~/third/file").unwrap();
        assert!(refused.contains("belongs to the polis third"));
    }

    #[test]
    fn whatever_is_unclear_lets_the_agent_go_on() {
        let mut agent = work_agent();
        assert_eq!(refusal(b"not json", &agent), None);
        assert_eq!(refusal(br#"{"cwd":"/","tool_input":{}}"#, &agent), None);
        agent.is_titan = true;
        agent.polis = "personal".into();
        assert_eq!(
            file(&agent, "~/granted/api/a.txt"),
            None,
            "its Titan moved to work"
        );
        agent.is_titan = false;
        agent.polis = "elsewhere".into();
        assert_eq!(file(&agent, "~/projects/app/a.txt"), None);
        agent.polis = "work".into();
        fs::write(agent.home.join("settings.json"), "{").unwrap();
        assert_eq!(file(&agent, "~/projects/app/a.txt"), None);
    }
}
