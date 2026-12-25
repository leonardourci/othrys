use crate::{
    client,
    home::{remove, Home},
    install,
    log::Line,
    serve::PORT,
};
use serde_json::Value;
use std::{
    fs, io,
    net::{IpAddr, TcpListener},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};
use sysinfo::Networks;
use tiny_http::{Request, Server};

const CHOICE: &str = "shared";
const LOGGED_AS: &str = "vitals.share";
const READERS: usize = 2;
/// Longer than the service takes to look whether it is shared.
const PATIENCE: Duration = Duration::from_secs(12);
const EVERY: Duration = Duration::from_millis(200);

pub fn choose(home: &Home, is_shared: bool) -> io::Result<()> {
    if is_shared {
        home.create_private("")?;
        fs::write(home.path(CHOICE), "")
    } else {
        remove(&home.path(CHOICE))
    }
}

pub fn is_chosen(home: &Home) -> bool {
    home.path(CHOICE).exists()
}

pub fn addresses() -> Vec<IpAddr> {
    let Ok(networks) = Networks::new_with_refreshed_list() else {
        return Vec::new();
    };
    let interfaces = networks.iter().map(|(name, network)| {
        let addresses = network.ip_networks().iter().map(|network| network.addr);
        (name.to_string_lossy(), addresses.collect())
    });
    addresses_of_tailscale(interfaces)
}

pub fn addresses_of_tailscale(
    interfaces: impl Iterator<Item = (impl AsRef<str>, Vec<IpAddr>)>,
) -> Vec<IpAddr> {
    interfaces
        .filter(|(name, addresses)| is_of_tailscale(name.as_ref(), addresses))
        .flat_map(|(_, addresses)| addresses)
        .filter(is_in_a_tailnet)
        .collect()
}

/// Internet providers and other VPNs use 100.64.0.0/10, too, so that range alone proves nothing.
fn is_of_tailscale(interface: &str, addresses: &[IpAddr]) -> bool {
    let is_nameless_on_a_mac = interface.starts_with("utun");
    if is_nameless_on_a_mac {
        return addresses.iter().any(has_prefix_of_tailscale);
    }
    interface.to_ascii_lowercase().starts_with("tailscale")
}

pub fn is_in_a_tailnet(address: &IpAddr) -> bool {
    match address {
        IpAddr::V4(four) => {
            let [first, second, ..] = four.octets();
            first == 100 && (64..128).contains(&second)
        }
        IpAddr::V6(_) => has_prefix_of_tailscale(address),
    }
}

fn has_prefix_of_tailscale(address: &IpAddr) -> bool {
    matches!(address, IpAddr::V6(six) if six.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0])
}

/// Answers on the addresses of Tailscale, which may come later, go away and change.
#[derive(Default)]
pub struct Share {
    doors: Vec<Door>,
    failed: Vec<IpAddr>,
}

struct Door {
    address: IpAddr,
    server: Arc<Server>,
    is_open: Arc<AtomicBool>,
}

impl Share {
    pub fn urls(&self, port: u16) -> Vec<String> {
        let open = self.doors.iter().filter(|door| door.is_open());
        open.map(|door| match door.address {
            IpAddr::V4(four) => format!("http://{four}:{port}"),
            IpAddr::V6(six) => format!("http://[{six}]:{port}"),
        })
        .collect()
    }

    /// `wanted` is nothing when it is not shared, and empty while Tailscale is away.
    pub fn follow(
        &mut self,
        wanted: Option<Vec<IpAddr>>,
        port: u16,
        home: &Home,
        answer: impl Fn(Request) + Clone + Send + 'static,
    ) {
        let was_open = !self.urls(port).is_empty();
        let Some(wanted) = wanted else {
            self.doors.drain(..).for_each(Door::close);
            self.failed.clear();
            if was_open {
                Line::info(LOGGED_AS).action("off").write(home);
            }
            return;
        };
        for door in &self.doors {
            let is_there = wanted.contains(&door.address);
            door.is_open.store(is_there, Ordering::Relaxed);
        }
        self.failed.retain(|address| wanted.contains(address));
        for address in wanted {
            if self.doors.iter().any(|door| door.address == address) {
                continue;
            }
            match Door::open(address, port, answer.clone()) {
                Ok(door) => {
                    self.doors.push(door);
                    self.failed.retain(|failed| *failed != address);
                }
                Err(error) if !self.failed.contains(&address) => {
                    self.failed.push(address);
                    Line::error(LOGGED_AS, &error).write(home);
                }
                Err(_) => {}
            }
        }
        let is_open = !self.urls(port).is_empty();
        if is_open != was_open {
            let action = if is_open { "on" } else { "away" };
            Line::info(LOGGED_AS).action(action).write(home);
        }
    }
}

impl Door {
    fn open(
        address: IpAddr,
        port: u16,
        answer: impl Fn(Request) + Clone + Send + 'static,
    ) -> io::Result<Self> {
        let listener = TcpListener::bind((address, port))?;
        let server = Server::from_listener(listener, None).map_err(io::Error::other)?;
        let door = Self {
            address,
            server: Arc::new(server),
            is_open: Arc::new(AtomicBool::new(true)),
        };
        for _ in 0..READERS {
            let (server, is_open) = (door.server.clone(), door.is_open.clone());
            let answer = answer.clone();
            thread::spawn(move || {
                while let Ok(request) = server.recv() {
                    if is_open.load(Ordering::Relaxed) {
                        answer(request);
                    }
                }
            });
        }
        Ok(door)
    }

    fn is_open(&self) -> bool {
        self.is_open.load(Ordering::Relaxed)
    }

    /// The library ends its listener by calling it, which can take long when the address is gone.
    fn close(self) {
        self.is_open.store(false, Ordering::Relaxed);
        thread::spawn(move || {
            for _ in 0..READERS {
                self.server.unblock();
            }
            drop(self.server);
        });
    }
}

pub fn on(home: &Home) -> io::Result<String> {
    choose(home, true)?;
    if !install::answers() {
        return Ok(
            "It is shared on Tailscale once it runs: othrys-vitals install starts it.\n".to_owned(),
        );
    }
    if addresses().is_empty() {
        return Ok(
            "Tailscale is not up here yet. This computer is shared as soon as it is.\n".to_owned(),
        );
    }
    let urls = urls_once(|urls| !urls.is_empty());
    let Some(url) = urls.first() else {
        return Ok(format!(
            "Something else uses port {PORT} on the address of Tailscale, often `tailscale serve`: \
             tailscale serve --https={PORT} off ends that. This computer is shared as soon as the port is free.\n"
        ));
    };
    Ok(format!(
        "Your other computers on Tailscale can ask this one at {url}\n\
         Everybody your tailnet lets reach this port can read, rename and change the waiting line. \
         Stop it with: othrys-vitals share --off\n"
    ))
}

pub fn off(home: &Home) -> io::Result<String> {
    if !is_chosen(home) {
        return Ok("It was not shared.\n".to_owned());
    }
    choose(home, false)?;
    urls_once(<[String]>::is_empty);
    Ok("It is no longer shared on Tailscale.\n".to_owned())
}

fn urls_once(is_so: impl Fn(&[String]) -> bool) -> Vec<String> {
    let started = Instant::now();
    loop {
        let urls = urls_now();
        if is_so(&urls) || started.elapsed() > PATIENCE {
            return urls;
        }
        thread::sleep(EVERY);
    }
}

fn urls_now() -> Vec<String> {
    client::ask(PORT, "GET", "/", "")
        .ok()
        .and_then(|(_, answer)| serde_json::from_str::<Value>(&answer).ok())
        .and_then(|answer| serde_json::from_value(answer["sharedAt"].clone()).ok())
        .unwrap_or_default()
}
