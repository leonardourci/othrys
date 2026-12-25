use std::{
    io::{Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    process::Command,
};

fn vitals(program: &Path, command: &str) -> String {
    let output = Command::new(program).arg(command).output().unwrap();
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{command}: {error}");
    String::from_utf8(output.stdout).unwrap()
}

fn answer() -> Option<String> {
    let mut stream = TcpStream::connect("127.0.0.1:4748").ok()?;
    let request = "GET /v1/now HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    stream.write_all(request.as_bytes()).ok()?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).ok()?;
    Some(answer)
}

#[test]
#[ignore = "changes what starts at login"]
fn it_installs_updates_itself_and_leaves_only_its_history() {
    let built = PathBuf::from(env!("CARGO_BIN_EXE_othrys-vitals"));
    let folder = std::env::home_dir().unwrap().join(".othrys-vitals");
    let name = format!("othrys-vitals{}", std::env::consts::EXE_SUFFIX);
    let installed = folder.join("bin").join(name);

    let said = vitals(&built, "install");
    assert!(said.contains("http://127.0.0.1:4748"), "{said}");
    assert!(answer().unwrap().contains("\"cores\""));
    assert!(installed.is_file());

    vitals(&built, "install");
    vitals(&installed, "install");
    assert!(answer().is_some());

    let shared = Command::new(&built).args(["install", "--share"]).output();
    let shared = shared.unwrap();
    assert!(shared.status.success());
    let said = String::from_utf8(shared.stdout).unwrap();
    assert!(said.contains("as soon as it is"), "{said}");
    vitals(&built, "install");
    assert!(folder.join("shared").exists());

    vitals(&built, "uninstall");
    assert!(answer().is_none());
    assert!(!installed.exists());
    assert!(folder.join("logs").is_dir());
    assert!(!folder.join("shared").exists());
    vitals(&built, "uninstall");

    vitals(&built, "install");
    vitals(&installed, "uninstall");
    assert!(answer().is_none());
    assert!(!installed.exists());
}
