use serde::Deserialize;
use std::collections::HashMap;
#[cfg(windows)]
use std::time::{Duration, Instant};

const PAGE_SIZE: usize = 100;
#[cfg(windows)]
const CACHE_TTL: Duration = Duration::from_secs(5 * 60);
#[cfg(windows)]
const RETRY_DELAY: Duration = Duration::from_secs(30);
#[cfg(windows)]
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Deserialize)]
struct CatalogPage {
    games: Vec<LibraryGame>,
    total: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LibraryGame {
    title: String,
    process_names: Vec<String>,
}

#[derive(Default)]
pub(crate) struct GameActivityCatalog {
    entries: HashMap<String, String>,
    #[cfg(windows)]
    next_check: Option<Instant>,
}

impl GameActivityCatalog {
    #[cfg(windows)]
    pub(crate) fn invalidate(&mut self) {
        self.next_check = None;
    }

    #[cfg(windows)]
    pub(crate) fn refresh_if_due(&mut self) {
        if self
            .next_check
            .is_some_and(|deadline| Instant::now() < deadline)
        {
            return;
        }

        let base_url = std::env::var("CATREALM_GAME_LIBRARY_BASE_URL")
            .unwrap_or_else(|_| "https://auth.catrealm.app".to_owned());
        let delay = match fetch_catalog(&base_url) {
            Ok(entries) => {
                self.entries = entries;
                CACHE_TTL
            }
            Err(_) => RETRY_DELAY,
        };
        self.next_check = Some(Instant::now() + delay);
    }

    pub(crate) fn lookup(&self, process_name: &str) -> Option<&str> {
        let name = process_name.trim().to_lowercase();
        let bare_name = name.strip_suffix(".exe").unwrap_or(&name);
        self.entries
            .get(&name)
            .or_else(|| self.entries.get(bare_name))
            .map(String::as_str)
            .or_else(|| {
                BUNDLED_GAMES
                    .iter()
                    .find(|(exe, _)| *exe == name)
                    .map(|(_, title)| *title)
            })
    }
}

#[cfg(windows)]
fn fetch_catalog(base_url: &str) -> Result<HashMap<String, String>, String> {
    let connector = native_tls::TlsConnector::new().map_err(|error| error.to_string())?;
    let agent = ureq::AgentBuilder::new()
        .timeout(REQUEST_TIMEOUT)
        .tls_connector(std::sync::Arc::new(connector))
        .build();
    let base_url = base_url.trim_end_matches('/');
    load_catalog(|page| {
        let url = format!("{base_url}/api/gamelibrary/games?page={page}&limit={PAGE_SIZE}");
        let response = agent
            .get(&url)
            .set("X-CatRealm-Client", "desktop")
            .call()
            .map_err(|error| error.to_string())?;
        serde_json::from_reader(response.into_reader()).map_err(|error| error.to_string())
    })
}

fn load_catalog(
    mut fetch_page: impl FnMut(usize) -> Result<CatalogPage, String>,
) -> Result<HashMap<String, String>, String> {
    let mut entries = HashMap::new();
    let mut page = 1;
    loop {
        let CatalogPage { games, total } = fetch_page(page)?;
        let received = games.len();
        for game in games {
            let title = game.title.trim();
            if title.is_empty() {
                continue;
            }
            for process_name in game.process_names {
                let name = process_name.trim().to_lowercase();
                if !name.is_empty() {
                    entries.insert(name, title.to_owned());
                }
            }
        }
        if received < PAGE_SIZE || page * PAGE_SIZE >= total {
            return Ok(entries);
        }
        page += 1;
    }
}

const BUNDLED_GAMES: &[(&str, &str)] = &[
    ("minecraft.exe", "Minecraft"),
    ("javaw.exe", "Minecraft: Java Edition"),
    ("robloxplayerbeta.exe", "Roblox"),
    ("fortniteclient-win64-shipping.exe", "Fortnite"),
    ("valorant-win64-shipping.exe", "VALORANT"),
    ("league of legends.exe", "League of Legends"),
    ("rocketleague.exe", "Rocket League"),
    ("eldenring.exe", "Elden Ring"),
    ("r5apex.exe", "Apex Legends"),
    ("overwatch.exe", "Overwatch 2"),
    ("cs2.exe", "Counter-Strike 2"),
    ("gta5.exe", "Grand Theft Auto V"),
    ("starrail.exe", "Honkai: Star Rail"),
    ("genshinimpact.exe", "Genshin Impact"),
    ("bh3.exe", "Honkai Impact 3rd"),
    ("osu!.exe", "osu!"),
    ("terraria.exe", "Terraria"),
    ("stardew valley.exe", "Stardew Valley"),
    ("palworld-win64-shipping.exe", "Palworld"),
    ("helldivers2.exe", "HELLDIVERS 2"),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_catalog_matches_approved_process_names_with_or_without_exe() {
        let entries = load_catalog(|page| {
            assert_eq!(page, 1);
            Ok(serde_json::from_str(
                r#"{
                "games": [
                    {"title": " Buckshot Roulette ", "processNames": [" Buckshot Roulette "]},
                    {"title": "Balatro", "processNames": ["Balatro.exe", "Balatro-Windows.exe"]}
                ],
                "total": 2
            }"#,
            )
            .unwrap())
        })
        .unwrap();
        let catalog = GameActivityCatalog {
            entries,
            ..Default::default()
        };
        assert_eq!(
            catalog.lookup("BUCKSHOT ROULETTE.EXE"),
            Some("Buckshot Roulette")
        );
        assert_eq!(catalog.lookup("balatro-windows.exe"), Some("Balatro"));
        assert_eq!(catalog.lookup("CS2.EXE"), Some("Counter-Strike 2"));
        assert_eq!(catalog.lookup("not-a-game.exe"), None);
    }

    #[test]
    fn loads_later_pages_before_replacing_the_catalog() {
        let entries = load_catalog(|page| {
            let game = || LibraryGame {
                title: "Example Game".to_owned(),
                process_names: vec![format!("page-{page}.exe")],
            };
            Ok(CatalogPage {
                games: if page == 1 {
                    std::iter::repeat_with(game).take(PAGE_SIZE).collect()
                } else {
                    vec![game()]
                },
                total: PAGE_SIZE + 1,
            })
        })
        .unwrap();
        assert!(entries.contains_key("page-1.exe"));
        assert!(entries.contains_key("page-2.exe"));
    }
}
