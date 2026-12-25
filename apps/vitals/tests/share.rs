use othrys_vitals::{
    home::Home,
    log,
    share::{addresses_of_tailscale, is_in_a_tailnet, Share},
};
use serde_json::Value;
use std::{
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, TcpListener, TcpStream},
    thread,
    time::{Duration, Instant},
};
use tiny_http::{Request, Response};

const HERE: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

fn all(addresses: &[&str]) -> Vec<IpAddr> {
    addresses.iter().map(|text| text.parse().unwrap()).collect()
}

#[test]
fn only_the_interface_of_tailscale_counts() {
    let found = |name: &str, addresses: &[&str]| {
        addresses_of_tailscale([(name, all(addresses))].into_iter())
    };
    let both = ["100.106.1.2", "fd7a:115c:a1e0::1:2"];
    assert_eq!(found("utun4", &both), all(&both));
    assert_eq!(
        found("tailscale0", &["fe80::1", "100.106.1.2"]),
        all(&["100.106.1.2"])
    );
    assert_eq!(found("Tailscale", &both), all(&both));
    for (name, address) in [
        ("utun100", "100.65.0.2"),
        ("en0", "100.65.0.2"),
        ("en0", "fd7a:115c:a1e0::1:2"),
        ("wwan0", "100.99.0.2"),
        ("tailscale0", "192.168.0.7"),
    ] {
        assert_eq!(found(name, &[address]), all(&[]), "{name} {address}");
    }
}

#[test]
fn a_tailnet_has_two_ranges() {
    for (address, is_inside) in [
        ("100.63.255.255", false),
        ("100.64.0.0", true),
        ("100.127.255.255", true),
        ("100.128.0.0", false),
        ("192.168.0.7", false),
        ("fd7a:115c:a1e0:ab12::1", true),
        ("fd7a:115c:a1e1::1", false),
        ("::1", false),
    ] {
        let address: IpAddr = address.parse().unwrap();
        assert_eq!(is_in_a_tailnet(&address), is_inside, "{address}");
    }
}

struct Computer {
    folder: tempfile::TempDir,
    share: Share,
    port: u16,
}

impl Computer {
    fn new() -> Self {
        let free = TcpListener::bind((HERE, 0)).unwrap();
        Self {
            folder: tempfile::tempdir().unwrap(),
            share: Share::default(),
            port: free.local_addr().unwrap().port(),
        }
    }

    fn follow(&mut self, wanted: Option<&[IpAddr]>) {
        let home = Home::at(self.folder.path());
        let answer = |request: Request| request.respond(Response::from_string("hello")).unwrap();
        let wanted = wanted.map(<[IpAddr]>::to_vec);
        self.share.follow(wanted, self.port, &home, answer);
    }

    fn is_shared(&self) -> bool {
        !self.share.urls(self.port).is_empty()
    }

    fn answers(&self) -> bool {
        let Ok(mut stream) = TcpStream::connect((HERE, self.port)) else {
            return false;
        };
        let request = "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap_or_default();
        answer.ends_with("hello")
    }

    fn log(&self) -> Vec<[Value; 2]> {
        log::saved(&Home::at(self.folder.path()))
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .map(|line| [line["action"].clone(), line["code"].clone()])
            .collect()
    }
}

#[test]
fn it_follows_tailscale_as_it_comes_goes_and_comes_back() {
    let mut computer = Computer::new();
    computer.follow(None);
    computer.follow(Some(&[]));
    assert!(!computer.is_shared());
    computer.follow(Some(&[HERE]));
    let url = format!("http://127.0.0.1:{}", computer.port);
    assert_eq!(computer.share.urls(computer.port), [url]);
    assert!(computer.answers());
    computer.follow(Some(&[]));
    assert!(!computer.is_shared() && !computer.answers());
    computer.follow(Some(&[HERE]));
    assert!(computer.is_shared() && computer.answers());
    let said: Vec<Value> = computer
        .log()
        .into_iter()
        .map(|[action, _]| action)
        .collect();
    assert_eq!(said, ["on", "away", "on"]);
}

#[test]
fn turning_it_off_frees_the_port() {
    let mut computer = Computer::new();
    computer.follow(Some(&[HERE]));
    assert!(computer.answers());
    computer.follow(None);
    assert!(!computer.is_shared());
    let started = Instant::now();
    while TcpListener::bind((HERE, computer.port)).is_err() {
        assert!(started.elapsed() < Duration::from_secs(20));
        thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_taken_port_is_said_once_and_used_when_it_is_free() {
    let mut computer = Computer::new();
    let other = TcpListener::bind((HERE, computer.port)).unwrap();
    for _ in 0..3 {
        computer.follow(Some(&[HERE]));
        assert!(!computer.is_shared());
    }
    assert_eq!(computer.log(), [[Value::Null, "IO_ADDRINUSE".into()]]);
    drop(other);
    computer.follow(Some(&[HERE]));
    assert!(computer.is_shared() && computer.answers());
}
