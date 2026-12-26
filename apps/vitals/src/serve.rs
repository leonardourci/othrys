use crate::{
    client, history,
    home::Home,
    line::{self, Asked, Change, Machine, WaitingLine},
    log::{Line, Repeats},
    name::{self, names, Names},
    own_use::Start,
    points::{self, Points},
    processes::Processes,
    reading,
    runs::{self, Found, Page, Runs, Told},
    share::{self, Share},
    watch::{Watch, EVERY},
    Sensors,
};
use chrono::{DateTime, SubsecRound, TimeDelta, Utc};
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};
use tiny_http::{Header, Method, Request, Response, Server};

pub const PORT: u16 = 4748;
const READERS: usize = 4;
const LARGEST_BODY: u64 = 16 * 1024;
const TOO_SLOW: Duration = Duration::from_secs(1);
const ADDRESSES: [&str; 9] = [
    "GET /v1/now",
    "GET /v1/day",
    "GET /v1/history?from=<time>&to=<time>&points=<number>",
    "PUT /v1/name",
    "GET /v1/runs?from=<time>&to=<time>&limit=<number>&before=<older>",
    "POST /v1/runs",
    "GET /v1/line",
    "POST /v1/line",
    "PUT /v1/line",
];

struct Service {
    home: Home,
    watch: Mutex<Watch>,
    runs: Mutex<Runs>,
    /// Locked after `runs`, never before, or two requests wait for each other.
    line: Mutex<WaitingLine>,
    share: Mutex<Share>,
    port: u16,
    repeats: Repeats,
    start: Start,
}

struct Refused {
    status: u16,
    why: String,
}

pub fn run(home: Home, port: u16) -> io::Result<()> {
    let start = Start::now();
    let server = match listen(port) {
        Ok(server) => Arc::new(server),
        Err(error) => {
            Line::error("vitals.start", &error).write(&home);
            return Err(error);
        }
    };
    let sensors = Sensors::open();
    let mut watch = Watch::new(reading::home_disk);
    for sample in crate::two_samples(&sensors) {
        watch.add(sample, &home);
    }
    let runs = Runs::open(&home);
    let line = WaitingLine::open(&home);
    let service = Arc::new(Service {
        home,
        watch: Mutex::new(watch),
        runs: Mutex::new(runs),
        line: Mutex::new(line),
        share: Mutex::default(),
        port: server
            .server_addr()
            .to_ip()
            .map_or(port, |address| address.port()),
        repeats: Repeats::default(),
        start,
    });
    stop_on_signal(&service)?;
    Line::info("vitals.start")
        .name(env!("CARGO_PKG_VERSION"))
        .write(&service.home);
    let ready = json!({ "url": format!("http://{}", server.server_addr()) });
    client::print(format!("{ready}\n"))?;

    for _ in 0..READERS {
        let (server, service) = (server.clone(), service.clone());
        thread::spawn(move || {
            while let Ok(request) = server.recv() {
                service.answer(request);
            }
        });
    }
    let mut last_look = Instant::now();
    loop {
        follow_tailscale(&service);
        thread::sleep(EVERY.to_std().unwrap_or_default());
        let started = Instant::now();
        let since_last_look = started - last_look;
        last_look = started;
        service.watch().add(sensors.sample(), &service.home);
        service.look_at_processes(line::looks_in(since_last_look));
        service.warn_when_slow("vitals.sample", None, started);
    }
}

fn follow_tailscale(service: &Arc<Service>) {
    let wanted = share::is_chosen(&service.home).then(share::addresses);
    let answering = service.clone();
    let answer = move |request| answering.answer(request);
    service
        .share()
        .follow(wanted, service.port, &service.home, answer);
}

fn listen(port: u16) -> io::Result<Server> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))?;
    Server::from_listener(listener, None).map_err(io::Error::other)
}

fn stop_on_signal(service: &Arc<Service>) -> io::Result<()> {
    let service = service.clone();
    let started = Instant::now();
    ctrlc::set_handler(move || {
        Line::info("vitals.stop")
            .action("signal")
            .ms(started.elapsed())
            .write(&service.home);
        std::process::exit(0);
    })
    .map_err(io::Error::other)
}

impl Service {
    fn watch(&self) -> MutexGuard<'_, Watch> {
        self.watch.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn runs(&self) -> MutexGuard<'_, Runs> {
        self.runs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn line(&self) -> MutexGuard<'_, WaitingLine> {
        self.line.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn share(&self) -> MutexGuard<'_, Share> {
        self.share.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn look_at_processes(&self, looks: u32) {
        if !self.runs().needs_processes() && self.line().is_empty() {
            return;
        }
        // KEEP: Read before anything is locked: a busy computer takes seconds, and a caller waits only two.
        let now = Utc::now();
        let processes = Processes::now();
        let needs_disk = self.line().needs_disk();
        let machine = self.machine(needs_disk);
        let mut runs = self.runs();
        let looked = runs.look(now, &processes, &self.home);
        if let Err(error) = looked {
            self.repeats
                .write(Line::error("vitals.runs", &error), &self.home);
        }
        let mut line = self.line();
        if !line.is_empty() {
            let using = |id: &str| runs.using(id);
            line.look(&processes, &machine, using, looks, now, &self.home);
        }
    }

    fn machine(&self, needs_disk: bool) -> Machine {
        Machine {
            cores: self.watch().cores(),
            memory: reading::memory(),
            disk: needs_disk.then(reading::home_disk).flatten(),
        }
    }

    fn answer(&self, mut request: Request) {
        let started = Instant::now();
        let url = request.url().to_owned();
        let (path, query) = url.split_once('?').unwrap_or((&url, ""));
        let (status, body) = match self.route(&mut request, path, query) {
            Ok(body) => (200, body),
            Err(refused) => {
                let line = Line::warn("vitals.request")
                    .name(address(path))
                    .code(format!("HTTP_{}", refused.status))
                    .ms(started.elapsed());
                self.repeats.write(line, &self.home);
                (refused.status, json!({ "error": refused.why }))
            }
        };
        let json = Header::from_bytes("Content-Type", "application/json; charset=utf-8")
            .expect("a fixed header");
        let answer = Response::from_string(body.to_string())
            .with_status_code(status)
            .with_header(json);
        let _reader_may_be_gone = request.respond(answer);
        self.warn_when_slow("vitals.request", Some(address(path)), started);
    }

    fn route(&self, request: &mut Request, path: &str, query: &str) -> Result<Value, Refused> {
        refuse_strangers(request)?;
        refuse_web_pages(request)?;
        let method = request.method().clone();
        let to = Utc::now();
        match (method, path) {
            (Method::Get, "/") => Ok(json!({
                "program": "othrys-vitals",
                "version": env!("CARGO_PKG_VERSION"),
                "sharedAt": self.share().urls(self.port),
                "addresses": ADDRESSES,
                "self": self.start.own_use(),
            })),
            (Method::Get, "/v1/now") => {
                let watched = self.watch().now(to, &self.home);
                let mut reading = watched.unwrap_or_else(|| crate::now(&self.home));
                reading.own_use = self.start.own_use();
                Ok(json!(reading))
            }
            (Method::Get, "/v1/day") => Ok(span(&self.home, to - TimeDelta::days(1), to)),
            (Method::Get, "/v1/history") => {
                let from = time(query, "from")?.ok_or_else(|| Refused::bad("Say from when."))?;
                let to = time(query, "to")?.unwrap_or(to);
                match value(query, "points") {
                    Some(most) => {
                        let most = parse_points(&most).map_err(|why| Refused::bad(&why))?;
                        Ok(thinned(&self.home, from, to, most))
                    }
                    None => Ok(span(&self.home, from, to)),
                }
            }
            (Method::Put, "/v1/name") => self.rename(request),
            (Method::Get, "/v1/runs") => {
                let from = time(query, "from")?.unwrap_or(to - TimeDelta::days(1));
                let to = time(query, "to")?.unwrap_or(to);
                let page = parse_page(value(query, "limit"), value(query, "before"))
                    .map_err(|why| Refused::bad(&why))?;
                Ok(runs_between(&self.runs(), &self.home, from, to, &page))
            }
            (Method::Post, "/v1/runs") => self.tell_run(request),
            (Method::Get, "/v1/line") => Ok(json!(self.line().shown())),
            (Method::Post, "/v1/line") => self.ask_line(request),
            (Method::Put, "/v1/line") => self.change_line(request),
            (_, path) if address(path) == UNKNOWN => Err(Refused {
                status: 404,
                why: "There is no such address. GET / lists them.".to_owned(),
            }),
            _ => Err(Refused {
                status: 405,
                why: "This address does not take that method. GET / lists them.".to_owned(),
            }),
        }
    }

    fn rename(&self, request: &mut Request) -> Result<Value, Refused> {
        let body: Value = json_body(request)?;
        let name = match body.get("name") {
            Some(Value::String(name)) => name,
            Some(Value::Null) => "",
            _ => {
                return Err(Refused::bad(
                    r#"Send {"name": "Homelab"}, or null to reset."#,
                ))
            }
        };
        name::save(&self.home, name).map_err(|refusal| Refused {
            status: if matches!(refusal, name::Refusal::NotSaved(_)) {
                500
            } else {
                400
            },
            why: refusal.to_string(),
        })?;
        Ok(json!(names(&self.home)))
    }

    fn tell_run(&self, request: &mut Request) -> Result<Value, Refused> {
        refuse_other_computers(request)?;
        let told: Told = json_body(request)?;
        let ended = told.ends().then(|| told.id.clone());
        let run = self.keep_run(told);
        if let Some(id) = ended {
            self.end_in_line(&id);
        }
        run
    }

    fn end_in_line(&self, id: &str) {
        let runs = self.runs();
        let mut line = self.line();
        if !line.end(id) {
            return;
        }
        let machine = self.machine(line.needs_disk());
        line.decide(&machine, |id| runs.using(id), Utc::now(), &self.home);
        line.save(&self.home);
    }

    fn ask_line(&self, request: &mut Request) -> Result<Value, Refused> {
        refuse_other_computers(request)?;
        let asked: Asked = json_body(request)?;
        let now = Utc::now().trunc_subsecs(3);
        let name = asked.name.clone();
        let last_runs = || runs::last_named(&self.home, &name, now.date_naive());
        let runs = self.runs();
        self.line()
            .ask(
                asked,
                now,
                last_runs,
                || self.machine(true),
                |id| runs.using(id),
                &self.home,
            )
            .map(|job| json!(job))
            .map_err(Refused::by_the_line)
    }

    fn change_line(&self, request: &mut Request) -> Result<Value, Refused> {
        let who = if is_from_another_computer(request) {
            "another_computer"
        } else {
            "this_computer"
        };
        let change: Change = json_body(request)?;
        let runs = self.runs();
        self.line()
            .change(
                &change,
                who,
                || self.machine(true),
                |id| runs.using(id),
                Utc::now().trunc_subsecs(3),
                &self.home,
            )
            .map(|line| json!(line))
            .map_err(Refused::by_the_line)
    }

    fn keep_run(&self, told: Told) -> Result<Value, Refused> {
        let now = Utc::now().trunc_subsecs(3);
        let processes = Processes::now();
        self.runs()
            .tell(told, now, || processes, &self.home)
            .map(|run| json!(run))
            .map_err(|refusal| Refused {
                status: match refusal {
                    runs::Refusal::Wrong(_) => 400,
                    runs::Refusal::Unknown => 404,
                    runs::Refusal::TooMany => 409,
                    runs::Refusal::NotSaved(_) => 500,
                },
                why: refusal.to_string(),
            })
    }

    fn warn_when_slow(
        &self,
        operation: &'static str,
        name: Option<&'static str>,
        started: Instant,
    ) {
        let took = started.elapsed();
        if took < TOO_SLOW {
            return;
        }
        let line = Line::warn(operation).action("slow").ms(took);
        let line = match name {
            Some(name) => line.name(name),
            None => line,
        };
        self.repeats.write(line, &self.home);
    }
}

pub fn span(home: &Home, from: DateTime<Utc>, to: DateTime<Utc>) -> Value {
    let mut answer = heading(home, from, to);
    answer["minutes"] = json!(history::minutes(home, from, to).collect::<Vec<_>>());
    answer
}

pub fn runs_between(
    runs: &Runs,
    home: &Home,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    page: &Page,
) -> Value {
    let Found { runs, older } = runs.between(home, from, to, page);
    let mut answer = heading(home, from, to);
    answer["runs"] = json!(runs);
    answer["older"] = json!(older.map(|place| place.to_string()));
    answer
}

pub fn thinned(home: &Home, from: DateTime<Utc>, to: DateTime<Utc>, most: u32) -> Value {
    let Points {
        points,
        hottest,
        hot,
    } = points::of(history::saved(home, from, to), from, to, most);
    let mut answer = heading(home, from, to);
    answer["points"] = json!(points);
    answer["hottest"] = json!(hottest);
    answer["hot"] = json!(hot);
    answer["since"] = json!(history::since(home));
    answer
}

fn heading(home: &Home, from: DateTime<Utc>, to: DateTime<Utc>) -> Value {
    let Names { name, computer } = names(home);
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "name": name,
        "computer": computer,
        "from": from.trunc_subsecs(0),
        "to": to.trunc_subsecs(0),
    })
}

pub fn parse_points(text: &str) -> Result<u32, String> {
    parse_number("points", text, points::MOST)
}

pub fn parse_page(limit: Option<String>, before: Option<String>) -> Result<Page, String> {
    let limit = limit.map(|text| parse_number("limit", &text, runs::LARGEST_PAGE));
    Ok(Page {
        limit: limit.transpose()?.map(|limit| limit as usize),
        before: before.map(|text| text.parse()).transpose()?,
    })
}

fn parse_number(name: &str, text: &str, most: u32) -> Result<u32, String> {
    text.parse()
        .ok()
        .filter(|number| (1..=most).contains(number))
        .ok_or_else(|| format!("{name} is a number from 1 to {most}."))
}

impl Refused {
    fn by_the_line(refusal: line::Refusal) -> Self {
        Self {
            status: match refusal {
                line::Refusal::Wrong(_) => 400,
                line::Refusal::NotWaiting => 404,
                line::Refusal::TooMany => 409,
            },
            why: refusal.to_string(),
        }
    }

    fn bad(why: &str) -> Self {
        Self {
            status: 400,
            why: why.to_owned(),
        }
    }
}

fn json_body<T: serde::de::DeserializeOwned>(request: &mut Request) -> Result<T, Refused> {
    let is_json = header(request, "Content-Type")
        .is_some_and(|kind| kind.split(';').next().unwrap_or("").trim() == "application/json");
    if !is_json {
        return Err(Refused {
            status: 415,
            why: "Send it as application/json.".to_owned(),
        });
    }
    let mut body = String::new();
    request
        .as_reader()
        .take(LARGEST_BODY)
        .read_to_string(&mut body)
        .map_err(|_| Refused::bad("The body could not be read."))?;
    serde_json::from_str(&body)
        .map_err(|_| Refused::bad("The body is not the JSON of this address."))
}

fn caller(request: &Request) -> Option<IpAddr> {
    request.remote_addr().map(SocketAddr::ip)
}

fn refuse_strangers(request: &Request) -> Result<(), Refused> {
    let is_known = |caller: IpAddr| caller.is_loopback() || share::is_in_a_tailnet(&caller);
    if caller(request).is_some_and(is_known) {
        return Ok(());
    }
    Err(Refused {
        status: 403,
        why: "Only your own computers on Tailscale can ask this one.".to_owned(),
    })
}

/// `tailscale serve` calls from this computer and says for whom in its headers.
fn is_from_another_computer(request: &Request) -> bool {
    !caller(request).is_some_and(|caller| caller.is_loopback())
        || header(request, "X-Forwarded-For").is_some()
        || header(request, "Host").is_some_and(|host| host.contains(".ts.net"))
}

fn refuse_other_computers(request: &Request) -> Result<(), Refused> {
    if is_from_another_computer(request) {
        return Err(Refused {
            status: 403,
            why: "Only programs on this computer can say what runs or waits here.".to_owned(),
        });
    }
    Ok(())
}

fn refuse_web_pages(request: &Request) -> Result<(), Refused> {
    let from_a_page =
        header(request, "Origin").is_some() || header(request, "Sec-Fetch-Site").is_some();
    let named = header(request, "Host").is_some_and(own_host);
    if from_a_page || !named {
        return Err(Refused {
            status: 403,
            why: "Web pages cannot ask this program.".to_owned(),
        });
    }
    Ok(())
}

// A web page can point a domain of its own at this computer, but not one of these names.
fn own_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|digit| digit.is_ascii_digit()) => name,
        _ => &host,
    };
    let address = name.trim_start_matches('[').trim_end_matches(']');
    address.parse::<IpAddr>().is_ok() || !name.contains('.') || name.ends_with(".ts.net")
}

const UNKNOWN: &str = "unknown";

fn address(path: &str) -> &'static str {
    match path {
        "/" => "/",
        "/v1/now" => "/v1/now",
        "/v1/day" => "/v1/day",
        "/v1/history" => "/v1/history",
        "/v1/name" => "/v1/name",
        "/v1/runs" => "/v1/runs",
        "/v1/line" => "/v1/line",
        _ => UNKNOWN,
    }
}

fn header<'a>(request: &'a Request, name: &'static str) -> Option<&'a str> {
    request
        .headers()
        .iter()
        .find(|header| header.field.equiv(name))
        .map(|header| header.value.as_str())
}

fn value(query: &str, name: &str) -> Option<String> {
    form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

fn time(query: &str, name: &str) -> Result<Option<DateTime<Utc>>, Refused> {
    value(query, name)
        .map(|text| parse_time(&text))
        .transpose()
        .map_err(|why| Refused::bad(&why))
}

pub fn parse_time(text: &str) -> Result<DateTime<Utc>, String> {
    text.parse::<DateTime<Utc>>()
        .map_err(|_| format!("{text} is not a time. Write it like 2026-12-24T15:00:00Z."))
}
