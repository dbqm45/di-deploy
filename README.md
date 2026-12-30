# di-deploy

Wdrożenie Delivery Intelligence Suite na jednej maszynie z Dockerem: `compose.yaml` z Caddy (TLS, osobna domena dla
każdej aplikacji), jednym Postgresem (osobna baza i rola dla każdej aplikacji) i aplikacjami z ich własnych obrazów.
Dostawca maszyny: Hetzner Cloud (DA4a, potwierdzone 2026-12-08); działa każda maszyna z Dockerem, dziesięcioma rekordami
DNS i portami 80/443. Od zera do suity pod własnym adresem krok po kroku: [`HETZNER.md`](HETZNER.md).

| Aplikacja | Repo | Usługi w compose | Domena (`.env`) |
|---|---|---|---|
| DI Identity | `dbqm45/di-identity` | `keycloak`, `identity`, `identity-admin` (polecenia) | `ID_DOMAIN` |
| DI Release | `dbqm45/evdt-service-shipscope` | `shipscope-migrate`, `shipscope-web`, `shipscope-worker` | `SHIPSCOPE_DOMAIN` |
| DI Decision | `dbqm45/pdi` | `pdi-receiver`, `pdi-mcp`, `pdi-console` | `PDI_DOMAIN`, `MCP_DOMAIN`, `DECIDE_DOMAIN` |
| DI Channels | `dbqm45/di-channels` | `channels` | `CHANNELS_DOMAIN` |
| DI Definition | `dbqm45/ci_for_sdlc` | `definition` | `DEFINITION_DOMAIN` |
| DI Release Control | `dbqm45/evdt-shipscope-flags` | `release-control-migrate`, `release-control-api`, `release-control-web` | `RELEASE_CONTROL_DOMAIN` |
| Sprintdeck | `dbqm45/sprintdeck` | `sprintdeck` (baza w Supabase Cloud) | `SPRINTDECK_DOMAIN` |
| DI Quality | `dbqm45/di-quality` (polecenie `qa`: `dbqm45/qa-platform`) | `quality` | `QUALITY_DOMAIN` |

Konsola DI Decision (`pdi-console`, DA4) działa pod `DECIDE_DOMAIN`: logowanie przez suitę (klient `di-decision`,
`PDI_SUITE_CLIENT_SECRET` w `env/pdi.env` od `suite-secrets.sh`), ten sam rejestr co odbiornik i MCP. Bez sekretu
konsola nie startuje i restartuje się, dopóki `suite-secrets.sh` go nie wpisze. `compose.yaml` podaje jej też adres
Admin Console (`PDI_SUITE_HOME_URL`, z `ID_DOMAIN`): przełącznik aplikacji w pasku górnym i link „Manage ›” sekcji
Connected. DI Definition czyta kopię indeksu
decyzji przez API MCP (`CI_PDI_URL`) własnym kontem usługowym (rola `di-decision:decisions-reader`; pdi przyjmuje je
tylko od klientów z `PDI_SERVICE_CLIENTS`). W Release Control Caddy kieruje `/api/*` prosto do API, a nie
przez nginx dashboardu, który podmieniłby adres klienta na swój (limity prób i dziennik audytu).

Podpowiedzi DI Decision („decyzje związane z tą prośbą” w MCP i „Before you decide” w konsoli) dopasowują także
znaczenie, nie tylko słowa: `pdi-mcp` i `pdi-console` mają `PDI_SEMANTIC=1`, a mały wielojęzyczny model liczy wektory
lokalnie w kontenerze (wektor prośby nie jest zapisywany). Przy pierwszej prośbie pobiera się z `huggingface.co`
(~240 MB) do woluminu `pdi-models`, więc maszyna potrzebuje wtedy wyjścia do tego hosta; bez modelu albo przy błędzie
podpowiedzi zostają na słowach. Potrzebny obraz pdi z `pdi[semantic]` (z `main` od dbqm45/pdi#327). Wektory z góry:
`docker compose exec pdi-mcp pdi-records hints --embed`; trafność: `/decisions/hints/stats` w konsoli, próg
`PDI_SEMANTIC_MIN` w `env/pdi.env`.

## Co jest gdzie

| Plik | Po co |
|---|---|
| `compose.yaml` | usługi, sieć `suite`, wolumeny; tylko Caddy wystawia porty |
| `Caddyfile` | domena → usługa; konsola administracyjna Keycloak i realm `master` niedostępne z zewnątrz |
| `postgres/init.sql` | rola i baza dla każdej aplikacji, bez superużytkownika i bez obchodzenia RLS; idempotentny |
| `scripts/db-init.sh` | uruchamia `init.sql` na działającej bazie po dodaniu aplikacji (sam z siebie działa tylko przy nowym woluminie) |
| `env.example/` | wzory `.env` (domeny, hasła baz) i `env/<aplikacja>.env` (sekrety każdej aplikacji osobno) |
| `scripts/init.sh` | tworzy `.env` i `env/` ze wzorów, losuje hasła i klucze, wspólne sekrety par aplikacji (pdi ↔ DI Channels, pdi ↔ DI Definition, DI Channels ↔ DI Definition, pdi ↔ Sprintdeck) i — przy prawdziwych domenach — adresy między aplikacjami oraz adresy powrotu logowania; nigdy nie nadpisuje ustawionej wartości |
| `scripts/sprintdeck-vault.sh` | sekret organizacji Sprintdecka (`SPRINTDECK_ORG_SECRET`) do Vault jego projektu Supabase; nigdy nie nadpisuje innej wartości |
| `scripts/suite-secrets.sh` | sekrety klientów z Keycloak do `env/identity.env` i do każdej aplikacji logującej przez suitę (z `SUITE_ORGANIZATION`) |
| `scripts/smoke.sh` | sprawdza każdą domenę z zewnątrz, także to, co ma NIE być publiczne |
| `scripts/suite-check.sh`, `scripts/agent-check.mjs` | sprawdzenie całości: stan połączeń z konsoli, DI Release → pdi przez publiczny adres; agent przez MCP (na komputerze właściciela) |
| `rehearsal/compose.yaml`, `scripts/rehearsal-ca.sh` | tylko próba generalna: aplikacje ufają lokalnemu CA Caddy |
| `scripts/backup.sh`, `scripts/restore-check.sh` | kopia pięciu baz i rejestru decyzji; próba odtworzenia |
| `scripts/monitor.sh` | co 5 minut z crona: kontenery, zdrowie aplikacji z zewnątrz, certyfikaty, dysk, wiek kopii; alarm na webhook, sygnał życia na zewnątrz |
| `tests/` | `npm test`: compose, Caddyfile i skrypty względem tego, czego potrzebują aplikacje (CI) |

Sekrety nigdy nie trafiają do repo: `.env`, `env/`, `backups/` i `agent-keys/` są w `.gitignore`. Klucz prywatny
pieczętowania ShipScope ma tylko jego worker (`env/shipscope-worker.env`).

## Pierwsze wdrożenie

1. **Maszyna** z Dockerem (całość ok. 6–8 GB RAM; Keycloak 1–2 GB), porty 80 i 443 otwarte. Osiem rekordów DNS
   (`id.`, `shipscope.`, `pdi.`, `mcp.`, `decide.`, `channels.`, `definition.`, `control.` w swojej domenie) wskazuje na jej adres.
2. **To repo** na maszynie. Obrazy aplikacji przychodzą z GitHub Container Registry (`ghcr.io/dbqm45/…`), publikowane
   przez workflow każdego produktu po jego testach; `*_TAG` w `.env` mówi, która wersja działa (`latest`,
   `sha-<commit>` albo `X.Y.Z`). Wzór `env.example/root.env` przypina wersje z `suite.yaml` w `dbqm45/di-contract`;
podnoś je razem z nim.

   ```sh
   git clone https://github.com/dbqm45/di-deploy && cd di-deploy
   ```

   Pakiet obrazu, który GitHub utworzył jako prywatny (np. `ci_for_sdlc`), wymaga logowania raz na maszynie:
   `docker login ghcr.io -u <login>` z tokenem z uprawnieniem `read:packages` — albo zmiany widoczności pakietu na
   publiczną w jego ustawieniach. Budowanie zamiast pobierania (bez rejestru): repozytoria produktów obok tego
   (`SRC`, domyślnie katalog nadrzędny) i `docker compose build`.

3. **Sekrety:** `scripts/init.sh` tworzy pliki i losuje hasła oraz klucze, a na końcu wypisuje, co trzeba uzupełnić
   ręcznie: domeny i `SUITE_ORGANIZATION` w `.env` (potem `init.sh` jeszcze raz: powiąże adresy); klient Google
   (`env/identity.env`, przekierowanie `https://<ID_DOMAIN>/realms/suite/broker/google/endpoint`); GitHub App
   i Atlassian (`env/shipscope.env`, klucz prywatny w jednej linii z `\n`); sekret nadawcy tf (`env/pdi.env`);
   Slack (`env/channels.env`); pierwszy właściciel, Atlassian, poczta i AI (`env/definition.env`).
4. **Start:**

   ```sh
   docker compose pull
   scripts/init.sh                                         # jeszcze raz: klucze pieczętowania ShipScope z jego obrazu
   docker compose up -d db caddy keycloak identity         # najpierw tożsamość
   docker compose --profile admin run --rm identity-admin configure
   scripts/suite-secrets.sh                                # sekrety klientów do aplikacji
   docker compose up -d                                    # reszta; Release Control nie startuje bez logowania
   scripts/smoke.sh
   scripts/suite-check.sh <alias organizacji>               # gdy organizacja już jest (krok 6)
   ```

5. **Administrator Keycloak:** konsola tylko przez tunel SSH (`KC_HOSTNAME_ADMIN`, domyślnie `http://localhost:8080`):

   ```sh
   ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(docker compose ps -q keycloak)")
   ssh -L 8080:$ip:8080 <maszyna>      # na swoim komputerze; konsola: http://localhost:8080/admin/
   ```

   Tam stały administrator w realmie `master` zamiast tymczasowego; nowe hasło w `.env`. Bez tunelu: `kcadm` w
   kontenerze (HETZNER.md, krok 11).
6. **Organizacja i ludzie:** `docker compose --profile admin run --rm identity-admin org create …` i dalej wg
   README `dbqm45/di-identity` („Polecenia”). Klucz publiczny agenta kładzie się w `agent-keys/`.
7. **Kopie zapasowe** z crona i pierwsza próba odtworzenia:

   ```sh
   15 3 * * * cd /opt/di-deploy && scripts/backup.sh >> backups/backup.log 2>&1
   ```

   `BACKUP_REMOTE` w `.env` (cel rsync, np. Hetzner Storage Box, HETZNER.md krok 11) kopiuje je poza maszynę. Po pierwszej kopii i co
   kwartał: `scripts/restore-check.sh`.
   Kopię `env/` trzymaj osobno od kopii danych: `backup.sh` jej nie bierze, a jest w niej `PDI_CONNECTIONS_KEY`
   (`env/pdi.env`, klucz połączeń dalszych organizacji DI Decision). Bez niego `restore-check.sh` nie otworzy tych
   połączeń i nie da się ich odtworzyć.
8. **Monitorowanie** (niżej): `ALERT_WEBHOOK_URL` i `MONITOR_PING_URL` w `.env`, `scripts/monitor.sh` w cronie.

## Sprawdzenie całości

Po starcie i po każdej aktualizacji, w tej kolejności:

1. `scripts/smoke.sh` sprawdza z zewnątrz każdą domenę przez Caddy i TLS, w tym to, co nie może być publiczne. Sprawdza
   też, że logowanie w Admin Console, DI Release, DI Definition i DI Release Control prowadzi do realmu `suite` z
   zakresem `organization:*`. Bez tego zakresu aplikacja nie widzi żadnej roli.
2. `scripts/suite-check.sh <alias organizacji>` sprawdza to, czego nie widać z zewnątrz. Konsola pyta każdą aplikację
   o stan połączeń organizacji, tak samo jak robi to strona Applications. DI Release dochodzi do odbiornika pdi przez
   jego publiczny adres, a tamtędy idą zdarzenia, bo `safeFetch` odrzuca adresy prywatne.
3. `node scripts/agent-check.mjs --key <klucz prywatny agenta> --client agent-<persona>-<org> --org <alias> --id
   https://<ID_DOMAIN> --mcp https://<MCP_DOMAIN>` uruchamia właściciel agenta na swoim komputerze, z Node 20, bo klucz
   prywatny nigdy nie trafia na serwer. Skrypt sprawdza, że token bez `organization:*` nie niesie żadnej roli, że z
   tym zakresem niesie role tylko tej organizacji i ma `di-decision` w `aud`, że MCP pdi go przyjmuje, odczyt działa,
   a zapis jest odrzucony (DI4). Niczego nie zapisuje.

## Monitorowanie

`scripts/monitor.sh` co 5 minut z crona sprawdza:

- czy działa każdy stały kontener (Caddy, Postgres, Keycloak i aplikacje; migracje i polecenia administracyjne
  się kończą, więc ich nie liczy) i czy żaden nie jest `unhealthy`;
- zdrowie każdej aplikacji z zewnątrz, przez jej domenę i TLS, jak `smoke.sh`, oraz `/health/worker` ShipScope (503,
  gdy worker nie synchronizuje albo kolejka webhooków stoi);
- certyfikaty: wygasający za mniej niż 14 dni znaczy, że Caddy nie odnawia (robi to ok. 30 dni przed końcem);
- zajęcie dysku tego katalogu i `/var/lib/docker` (próg 85%) oraz wiek najnowszej kopii (ponad 26 godzin to
  nieudany `backup.sh`).

Problemy wypisuje (kod wyjścia 1). Alarm na `ALERT_WEBHOOK_URL` (webhook przychodzący zgodny ze Slackiem, np. kanał
dyżurny) idzie tylko przy zmianie listy problemów, potem co `MONITOR_REPEAT_HOURS` (6), dopóki trwa, i raz, gdy
wszystko wróci do normy. Nieudane wysłanie ponawia przy następnym przebiegu.

Skrypt na tej samej maszynie nie zgłosi, że ona sama, Docker albo cron nie działają. Dlatego po każdym przebiegu bez
problemów woła `MONITOR_PING_URL`: usługa „dead man's switch” z zewnątrz (np. healthchecks.io, Better Stack, Uptime
Kuma w trybie push na innej maszynie) alarmuje, gdy sygnał nie przyjdzie przez ok. 15 minut. Warto też dodać tam
zwykły monitor HTTP na `https://<SHIPSCOPE_DOMAIN>/health/worker` i `https://<ID_DOMAIN>/realms/suite/.well-known/openid-configuration`.
Publiczna strona stanu ShipScope (`/status`) pokazuje stan workera z 90 dni.

```sh
*/5 * * * * cd /opt/di-deploy && mkdir -p monitor && scripts/monitor.sh >> monitor/monitor.log 2>&1
```

Oba adresy są sekretami: idą do curla na standardowym wejściu, nigdy w linii poleceń ani w logu. Na próbie
z lokalnymi certyfikatami Caddy (ważnymi kilka dni) `MONITOR_CERT_DAYS=0` wyłącza sprawdzanie certyfikatów,
a `MONITOR_CACERT` wskazuje lokalne CA, jak `SMOKE_CACERT`.

## DI Quality

DI Quality ma dwie części. Usługa `quality` (`dbqm45/di-quality`) działa na tej maszynie pod `QUALITY_DOMAIN`:
logowanie przez suitę (klient `di-quality`, `OIDC_CLIENT_SECRET` w `env/quality.env` od `suite-secrets.sh`), własna
baza `quality`, przełącznik aplikacji; od kroku Q2 planu (`dbqm45/qa-platform` `docs/plan-quality-service.pl.md`)
przyjmie wyniki testów i pokaże raporty. Polecenie `qa` (`dbqm45/qa-platform`) nie jest usługą tej maszyny: uruchamia
testy w CI projektu albo lokalnie i po przebiegu wysyła wynik (`tests.completed`, kontrakt 0.28.0) do odbiornika pdi,
który pokazuje go przy bramce zmiany. `scripts/init.sh` losuje sekret nadawcy `PDI_DI_QUALITY_SIGNING_SECRET` w
`env/pdi.env`; w CI z DI Quality ustaw tę samą wartość jako sekret `QA_PDI_SIGNING_SECRET` i
`QA_PDI_EVENTS_URL=https://<PDI_DOMAIN>` (qa-platform `docs/ci.md`). Bez tych dwóch zmiennych `qa` niczego nie wysyła.

Przebiegi faz tf (szablon `sdlc-phase.yml` w repozytorium projektu) też nie są usługą tej maszyny. Podpisują zdarzenia
(`/events/tf`), dziennik działań agentów (`/audit/tf`) i pytanie drugiego przeglądu o model organizacji (`GET /model`)
sekretem `PDI_TF_SIGNING_SECRET`, który `scripts/init.sh` losuje w `env/pdi.env`. W repozytorium z przebiegami tf ustaw tę
samą wartość jako sekret `PDI_TF_SIGNING_SECRET` i zmienną `PDI_EVENTS_URL=https://<PDI_DOMAIN>`. Bez sekretu odbiornik
nie ma żadnej z tych trzech tras: lista tras w jego logu startowym pokazuje, które są włączone. Na serwerze, na którym
`scripts/init.sh` uruchomiono przed tą zmianą, uruchom go jeszcze raz (nie zmienia ustawionych wartości) i
`docker compose up -d pdi-receiver`.

Raz, przy dodaniu usługi `quality` (przed pierwszym workflow Deploy z nią, bo compose wymaga `QUALITY_DOMAIN` i
`QUALITY_DB_PASSWORD`):

1. Rekord DNS `quality.` na tę maszynę, `QUALITY_DOMAIN` w `.env`, potem `git pull` i `scripts/init.sh`: wylosuje
   `QUALITY_DB_PASSWORD`, utworzy `env/quality.env` i wpisze `APP_URL_DI_QUALITY` oraz `REDIRECT_DI_QUALITY`
   (`https://<QUALITY_DOMAIN>/callback`) w `env/identity.env`.
2. `scripts/db-init.sh`: rola i baza `quality`.
3. `docker compose up -d identity` (nowa lista `OIDC_SERVICE_CLIENTS`), potem
   `docker compose --profile admin run --rm identity-admin configure` (adres powrotu i rola
   `di-identity:applications-reader` konta usługowego `di-quality`; potrzebna wersja di-identity z tą rolą w
   `keycloak/suite.json`) i `scripts/suite-secrets.sh`: wpisze `OIDC_CLIENT_SECRET` w `env/quality.env`.
4. `docker compose up -d quality` (albo workflow Deploy), potem `scripts/smoke.sh`.
5. W Admin Console: Applications → DI Quality włączony, Members → rola DI Quality (`viewer`, `editor` albo `admin`)
   dla osób.

Od di-quality 0.1.3 strona historyjki czyta tytuł i kryteria akceptacji z DI Definition (`DEFINITION_URL`, w
`compose.yaml` ustawione na `https://<DEFINITION_DOMAIN>`). Konto usługowe `di-quality` potrzebuje do tego roli
`di-definition:items-reader` (di-identity 0.1.44): raz po wdrożeniu tej wersji uruchom
`docker compose --profile admin run --rm identity-admin configure`. Bez roli DI Definition odmawia, a strona pokazuje
kryteria z samych tagów testów z uwagą, że DI Definition jest niedostępne.

Od di-quality 0.1.5 przebieg można wysłać z laptopa po `qa login` (`qa` 0.2.5), w imieniu osoby i bez tokenu
wysyłki: `compose.yaml` ustawia `OIDC_AUTHORIZED_PARTIES: di-quality-cli`, więc usługa przyjmuje token publicznego
klienta `di-quality-cli` (jest w realmie od dawna, odbiorca `di-quality`). Wysłać może tylko osoba z rolą DI Quality
`editor` albo `admin` w organizacji projektu; `configure` nie jest potrzebne.

Od di-quality 0.1.10 organizacja inna niż organizacja domyślna DI Definition (`CI_SUITE_ORGANIZATION`) czyta kryteria
własnym tokenem kryteriów: jej admin wystawia go w DI Definition (Settings → Organization tokens, zakres `criteria`)
i wkleja na stronie organizacji w DI Quality. Usługa trzyma go zaszyfrowany kluczem `QUALITY_TOKEN_KEY` z
`env/quality.env`. Raz, przed pierwszym workflow Deploy z tą wersją, uruchom na serwerze `scripts/init.sh`: wylosuje
klucz i nie zmieni innych wartości. Bez klucza wszystko działa jak dotąd, a formularz mówi, że operator go nie ustawił.
Klucza nie zmieniaj, gdy tokeny są zapisane: zapisane przestają działać i admini muszą wkleić je jeszcze raz.

## Sprintdeck

Sprintdeck (`dbqm45/sprintdeck`, Next.js z Supabase) działa na tej maszynie jako usługa `sprintdeck` pod
`SPRINTDECK_DOMAIN`, ale jego baza, logowanie Supabase i Realtime są w projekcie Supabase Cloud, nie w tutejszym
Postgresie. Adres i klucz publiczny (publishable) tego projektu są wbudowane w obraz: ustawia je workflow CI
Sprintdecka ze zmiennych repozytorium `NEXT_PUBLIC_SUPABASE_URL` i `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (jego
`README.md`, „Wdrożenie”). Klucza `secret`/`service_role` Supabase nie potrzeba ani tu, ani w obrazie. Do
`docker compose build sprintdeck` te same dwie wartości podaj w `.env` jako `SPRINTDECK_SUPABASE_URL` i
`SPRINTDECK_SUPABASE_PUBLISHABLE_KEY`.

Raz, przy dodaniu Sprintdecka:

1. Rekord DNS `sprintdeck.` na tę maszynę, `SPRINTDECK_DOMAIN` w `.env`, potem `scripts/init.sh`: wpisze
   `APP_URL_SPRINTDECK` i `REDIRECT_SPRINTDECK` (`https://<SPRINTDECK_DOMAIN>/auth/suite/callback`) w
   `env/identity.env`, `PDI_SPRINTDECK_URL` w `env/pdi.env` i wspólny sekret pokoju z agendy DI Decision
   (`PDI_SPRINTDECK_SECRET` w `env/pdi.env` i `env/sprintdeck.env`). Wartości już ustawione zostają: sprawdź, czy
   wpisane wcześniej ręcznie wskazują ten adres.
2. `docker compose --profile admin run --rm identity-admin configure` i `scripts/suite-secrets.sh`: wpisze
   `SUITE_CLIENT_SECRET` (sekret klienta `sprintdeck`) i `SUITE_ORGANIZATION` w `env/sprintdeck.env`; adres realmu
   (`SUITE_ISSUER`) i adres publiczny (`SPRINTDECK_PUBLIC_URL`) podaje `compose.yaml`.
3. W Supabase Auth dostawca Keycloak: Client ID `sprintdeck`, ten sam sekret co `SUITE_CLIENT_SECRET_SPRINTDECK` z
   `env/identity.env`, adres `https://<ID_DOMAIN>/realms/suite`, e-mail opcjonalny; Site URL
   `https://<SPRINTDECK_DOMAIN>`.
4. `docker compose up -d identity sprintdeck pdi-console pdi-mcp` (albo workflow Deploy), potem `scripts/smoke.sh`.
5. W Admin Console: Applications → Sprintdeck włączony, Members → rola Sprintdeck `member` dla osób.

Organizacje (od obrazu z dbqm45/sprintdeck#36, plan `docs/plan-wielodostepnosc.md` w Sprintdecku): osoba wchodzi przez
suitę jako członek każdej organizacji, w której ma rolę `member`, a pokoje należą do organizacji. Serwer podpisuje jej
organizacje sekretem `SPRINTDECK_ORG_SECRET` (`env/sprintdeck.env`), a baza sprawdza podpis tą samą wartością z Vault
projektu (`sprintdeck_org_secret`). Raz, przed takim obrazem:

1. Migracja bazy z repozytorium Sprintdecka (`npx supabase db push --remote`, jego `README.md`, „Wdrożenie”); jest
   zgodna wstecz, więc może iść przed obrazem.
2. `scripts/init.sh`: wylosuje `SPRINTDECK_ORG_SECRET`, gdy go nie ma.
3. `scripts/sprintdeck-vault.sh`: zapyta o connection string projektu (Supabase: Connect → Session pooler; wpisywany
   bez echa) i zapisze sekret w Vault przez `psql` w obrazie `postgres:16-alpine`. Nie wypisuje żadnej z wartości; gdy
   w Vault jest już inna, zgłasza to i niczego nie zmienia.
4. Workflow Deploy z nowym `SPRINTDECK_TAG`. Bez sekretu po którejkolwiek stronie logowanie przez suitę kończy się
   błędem „failed”, a pokoje bez logowania działają dalej.

Tylko pokoje organizacji (krok 6 tego planu): `compose.yaml` ustawia `SPRINTDECK_ANONYMOUS_ROOMS: "0"`, więc strona
startowa prosi o logowanie przez suitę zamiast pokoju bez logowania. Bazę przełącza się raz, przed takim wdrożeniem,
w SQL Editor projektu Supabase Sprintdecka:

1. `select private.assign_suite_rooms('<organizacja>');` przypisuje organizacji dawne pokoje bez organizacji, które
   założyła osoba zalogowana przez suitę (zwraca ich liczbę).
2. `update private.config set anonymous_rooms = false;` sprawia, że baza przestaje zakładać pokoje bez organizacji.

Dawne pokoje osób bez logowania zostają bez organizacji i działają dla tych, którzy mają link.

## DI Channels: Slack z konsoli

Od DI Channels 0.1.20 i di-identity 0.1.50 administrator organizacji podłącza przestrzeń Slacka swojej firmy
przyciskiem „Connect Slack” na stronie *Channels* konsoli (OAuth jednej aplikacji Slack suity, plan
`docs/plan-wielodostepnosc.md` w dbqm45/di-channels). Przestrzeń z `SLACK_BOT_TOKEN` zostaje przestrzenią organizacji
domyślnej (`SUITE_ORGANIZATION`). Raz, żeby to włączyć:

1. W ustawieniach aplikacji Slack (api.slack.com/apps): *OAuth & Permissions* → *Redirect URLs* →
   `https://<CHANNELS_DOMAIN>/slack/oauth/callback`, *Save URLs*; potem *Manage Distribution* → *Activate Public
   Distribution*. Z *Basic Information* → *App Credentials* weź *Client ID* i *Client Secret*.
2. Na serwerze `scripts/init.sh`: losuje `DI_CHANNELS_TOKEN_KEY` w `env/channels.env` (pieczętuje tokeny botów
   podłączonych przestrzeni; po pierwszym podłączeniu nie wolno go zmienić).
3. W `env/channels.env` wpisz w edytorze `SLACK_CLIENT_ID` i `SLACK_CLIENT_SECRET` oraz, jeśli jest puste,
   `SLACK_TEAM_ID` (identyfikator `T…` przestrzeni z `SLACK_BOT_TOKEN`; bez niego, gdy inna organizacja się podłączy,
   przestrzeń ze zmiennych przestaje odpowiadać). `grep -c '^SLACK_TEAM_ID=T' env/channels.env` wypisuje `1`, gdy jest.
4. `scripts/init.sh` jeszcze raz: dopisuje `DI_CHANNELS_PUBLIC_URL` (`https://<CHANNELS_DOMAIN>`) dopiero przy obu
   wartościach z kroku 3, bo DI Channels nie startuje z częścią z trzech.
5. `docker compose up -d channels` i `scripts/smoke.sh`.

Bez kroków 3–5 DI Channels działa jak dotąd, a „Connect Slack” w konsoli kończy się odmową z powodem.

## Gateway modelu organizacji suity

Krok 8g [planu modelu AI dla wielu firm](https://github.com/dbqm45/di-identity/blob/main/docs/plan-model-wielu-firm.md):
gateway tylko organizacji `SUITE_ORGANIZATION`, nie całej suity (inna firma podłącza swój). Usługa `model-gateway` to
Envoy 1.36 (obraz przypięty skrótem) z konfiguracją z `model-gateway/` i przykładem z
[`gateway-modelu.md`](https://github.com/dbqm45/di-identity/blob/main/docs/gateway-modelu.md):

- przyjmuje tylko token suity podpisany kluczem z JWKS realmu `suite`, z odbiorcą
  `di-model-gateway:<SUITE_ORGANIZATION>` (nigdy wspólnym) i `azp` jednego z czterech klientów modelu
  (`di-definition-model`, `di-channels-model`, `di-quality-model`, `di-decision-model`); token nie idzie dalej;
- przepuszcza tylko `GET /v1/models` i `POST /v1/messages` do API Anthropic, z kluczem, który ma tylko ten kontener
  (`env/model-gateway.env`, `ANTHROPIC_API_KEY`); reszta to 404;
- najwyżej `MODEL_GATEWAY_REQUESTS_PER_MINUTE` zapytań na minutę, wszystkie aplikacje razem (domyślnie 60; powyżej
  429). Limit kosztów to miesięczny limit wydatków osobnego workspace w Anthropic Console.

Bez `COMPOSE_PROFILES=model-gateway` usługa nie startuje, a `AI_DOMAIN` jest pusty (Caddy obsługuje wtedy tylko
lokalną nazwę bez certyfikatu publicznego). Włączenie, raz:

1. W Anthropic Console osobny workspace dla suity z miesięcznym limitem wydatków (decyzja 2026-12-25: 50 USD) i klucz
   API w tym workspace. Klucz wpisuje się tylko na serwerze, nigdy w czacie ani w aplikacjach.
2. Rekord DNS A dla adresu gatewaya (np. `ai.<domena suity>`) na ten serwer.
3. Na serwerze: `sh scripts/init.sh` (tworzy `env/model-gateway.env`), klucz w `env/model-gateway.env`, a w `.env`
   `AI_DOMAIN=<adres>` i `COMPOSE_PROFILES=model-gateway`.
4. `docker compose up -d caddy model-gateway`, potem `scripts/smoke.sh`: `ok 401 https://<adres>/v1/models`. Kolejne
   wdrożenia (`scripts/deploy.sh`) uruchamiają go same, bo `docker compose` czyta `COMPOSE_PROFILES` z `.env`.
5. Admin Console → organizacja suity → **AI model** → *Connect a model*: adres `https://<adres>`, uwierzytelnienie
   token suity; **Read the model list**, model domyślny (decyzja: `claude-opus-5-5`), **Check the model** w każdej
   aplikacji.

Wyłączenie: usunąć połączenie na stronie **AI model** (aplikacje wracają do własnych ustawień), potem
`docker compose stop model-gateway` i usunąć `COMPOSE_PROFILES` z `.env`. Nowy klucz: wpisać go w
`env/model-gateway.env`, `docker compose up -d --force-recreate model-gateway`, stary unieważnić w Anthropic Console.

Próba (2026-12-25, lokalny Docker, Keycloak z obrazu DI Identity 0.1.59 po `configure`, organizacje `di` i `acme`,
Caddy z lokalnymi certyfikatami, fikcyjny klucz):

| Żądanie do `https://ai.suite.test` | Wynik |
|---|---|
| bez tokenu | 401 `Jwt is missing` |
| `di-channels-model` i `di-quality-model` z `scope=model-gateway-di`, `GET /v1/models` i `POST /v1/messages` | Anthropic: 401 `invalid x-api-key` (żądanie doszło z kluczem gatewaya) |
| `di-channels-model` bez zakresu (bez odbiorcy) | 403 `Audiences in Jwt are not allowed` |
| `di-channels-model` z `scope=model-gateway-acme` | 403 `Audiences in Jwt are not allowed` |
| token usługowy `di-channels` (odbiorcy usług suity) | 403 `Audiences in Jwt are not allowed` |
| ważny token, `POST /v1/models` albo `GET /v1/complete` | 404 |
| limit 3 na minutę: pięć zapytań z tokenem | 401, 401, 401, 429, 429; bez tokenu dalej 401 |

Klucza nie ma w logach; `start.sh` przekazuje go do konfiguracji przez środowisko `awk`, nie przez wiersz poleceń.

## Aktualizacja

Nowa wersja aplikacji: `*_TAG` w `.env`, potem `docker compose pull && docker compose up -d` i `scripts/smoke.sh`.
Na serwerze z 2026-12-08 robi to workflow Deploy z wersjami z `env.example/root.env` (`HETZNER.md`, „Wdrożenie z GitHub”).
Nowa aplikacja w tym repo: `git pull`, `scripts/init.sh` (jej pliki i sekrety), `scripts/db-init.sh` (jej baza),
`configure` i `scripts/suite-secrets.sh`, gdy loguje przez suitę, potem `docker compose up -d`.

Raz, przy dodaniu konsoli DI Decision (`pdi-console`): rekord DNS `decide.`, `DECIDE_DOMAIN` w `.env`, potem
`scripts/init.sh` (`REDIRECT_DI_DECISION` i `PDI_CONSOLE_URL` wpisze sam). Oba adresy DI Decision w di-identity
ustawia `compose.yaml`: `APP_URL_DI_DECISION` to odbiornik (`https://<PDI_DOMAIN>`, tylko on odpowiada na podpisane
`/api/suite/connections` i `/api/suite/operating-model`), `PAGE_URL_DI_DECISION` to konsola (`https://<DECIDE_DOMAIN>`,
link w przełączniku aplikacji i na stronie Applications); wartość w `env/identity.env` nic nie zmienia.
Następnie `configure` (adres powrotu i rola
`decisions-reader` dla DI Definition; di-identity z `serviceOnlyRoles`), `scripts/suite-secrets.sh` (sekret konsoli
i `CI_PDI_URL` DI Definition) i `docker compose up -d`.
ShipScope i DI Release Control same uruchamiają migracje przed nowym kodem (`*-migrate`), DI Definition i di-identity
przy starcie.

Raz, przy przejściu na Keycloak z motywem logowania suity (di-identity od 0.1.40, obraz `di-identity-keycloak` z tym
samym `DI_IDENTITY_TAG`; plan w `dbqm45/di-identity` `docs/plan-motyw-logowania.md`): po wdrożeniu uruchom `configure`,
który ustawia realmowi `loginTheme: suite`. Do tego czasu strony logowania wyglądają jak dotąd; kolejność jest
bezpieczna w obie strony.

Raz, przy modelu organizacji (AN14 krok 3: di-identity z klientem `di-definition-model`, DI Definition z trasami
strony *AI model*): po wdrożeniu `scripts/init.sh` (wspólny sekret `MODEL_SECRET_DI_DEFINITION` ↔
`CI_SUITE_MODEL_SECRET`), `configure` (klient `di-definition-model` bez ról, od DI Identity 0.1.59 z odbiorcą tylko
`di-model-gateway:<alias>` organizacji),
`scripts/suite-secrets.sh` (`CI_SUITE_MODEL_CLIENT_SECRET` DI Definition) i
`docker compose up -d identity definition`. Do tego czasu strona *AI model* mówi przy DI Definition, że aplikacja nie
ma tras modelu, a DI Definition działa na własnych ustawieniach AI. Klucz do gatewaya przyjmującego tylko klucz
(`CI_AI_GATEWAY_KEY` w `env/definition.env`) wpisuje ręcznie ten, kto go dostał od właściciela gatewaya.

Raz, przy modelu organizacji w DI Channels (di-identity od 0.1.47 z klientem `di-channels-model` i rolą
`di-identity:model-connection-reader` dla `di-channels`, DI Channels od 0.1.17): po wdrożeniu `configure`, potem
`scripts/suite-secrets.sh` (wspólny sekret `MODEL_SECRET_DI_CHANNELS` ↔ `SUITE_MODEL_SECRET` i
`SUITE_MODEL_CLIENT_SECRET`; powstają tu, nie w `scripts/init.sh`, bo DI Channels przyjmuje je tylko razem z
połączeniem z suitą i `SUITE_ORGANIZATION`) i `docker compose up -d identity channels`. Kolejność ma znaczenie: bez
roli z `configure` DI Channels dostaje 403 przy odczycie połączenia z modelem i wyłącza sugestie oraz podsumowania,
dopóki odczyt się nie uda. Klucz do gatewaya przyjmującego tylko klucz (`DI_CHANNELS_AI_GATEWAY_KEY` w
`env/channels.env`) wpisuje ręcznie ten, kto go dostał od właściciela gatewaya.

Raz, przy modelu organizacji w `qa --assist` (di-identity od 0.1.48 z klientem `di-quality-model` i rolą
`di-identity:model-connection-reader` dla `di-quality`, DI Quality od 0.1.6 z trasą `GET /api/v1/model`, `qa` od
0.2.10): po wdrożeniu `configure`, potem `scripts/suite-secrets.sh` (`SUITE_MODEL_CLIENT_SECRET` w `env/quality.env`;
nie zależy od `SUITE_ORGANIZATION`, bo organizację wskazuje każde zapytanie) i `docker compose up -d identity quality`.
Bez roli DI Quality odpowiada `qa` 503 i `--assist` się zatrzymuje (gdy ustawiony jest `QA_QUALITY_URL`). Klucz do
gatewaya przyjmującego tylko klucz (`QA_AI_GATEWAY_KEY`) trzyma u siebie ten, kto uruchamia `qa`, nie serwer.

Raz, przy modelu organizacji w drugim przeglądzie tf (di-identity od 0.1.49 z klientem `di-decision-model` i rolą
`di-identity:model-connection-reader` dla `di-decision`, pdi od `sha-56c20b1` z trasą `GET /model` odbiornika): po
wdrożeniu `configure`, potem `scripts/suite-secrets.sh` (`PDI_SUITE_MODEL_CLIENT_SECRET` w `env/pdi.env`) i
`docker compose up -d identity pdi-receiver`. Odbiornik dostaje teraz `PDI_SUITE_ISSUER` z `compose.yaml`, bo pdi
przyjmuje ustawienia suity tylko w komplecie: na nowym serwerze odbiornik, tak jak konsola, restartuje się,
dopóki `suite-secrets.sh` nie wpisze `PDI_SUITE_CLIENT_SECRET`. Trasa działa, gdy odbiornik ma `PDI_TF_SIGNING_SECRET`; repozytorium
z przebiegami tf potrzebuje `PDI_EVENTS_URL=https://<PDI_DOMAIN>` i tego samego sekretu, a klucz do gatewaya
przyjmującego tylko klucz (`PDI_AI_GATEWAY_KEY`) trzyma ono u siebie, nie serwer.

Raz, przy uprawnieniach agentów (AN16 krok 2, di-identity od 0.1.62: migracja `008`, rola
`di-identity:agent-permissions-reader` dla `di-decision`, klient `di-agent-factory-cli` z drugim odbiorcą
`di-identity` bez ról): po wdrożeniu uruchom `configure`. Bez niego macierz da się ustawić w Admin Console (Agents →
Permissions), ale `tf update` dostaje 401, a DI Decision 403 przy jej odczycie. Zmiennych i sekretów nie trzeba
zmieniać.

Raz, przy przejściu na role per organizacja (di-identity od 0.1.23 i aplikacje, które czytają role z
`organization.<alias>`; plan w `dbqm45/di-identity` `docs/plan-role-per-organizacja.md`): po `docker compose up -d`
uruchom `configure`, potem `docker compose --profile admin run --rm identity-admin roles migrate`, który tylko
wypisuje, kto ma rolę w całym realmie i do których organizacji trafi. Po przejrzeniu tej listy uruchom to samo z
`apply`. Osoby w kilku organizacjach dostają rolę w każdej i są wypisane do przeglądu. Kto nie należy do żadnej
organizacji, zostaje bez zmian, a decyzję podejmuje administrator. Ponowne uruchomienie kończy się komunikatem
„nothing to move”. Do tego czasu aplikacje nie widzą ról nadanych w całym realmie, więc te dwa kroki wykonaj zaraz po
aktualizacji.

## Próba generalna (2026-11-30)

Lokalny Docker, domeny `*.suite.test`, certyfikaty lokalne Caddy (`CADDY_GLOBAL_OPTIONS=local_certs`), bez
prawdziwych Google, GitHub i Slacka:

- kroki 3–4 jak wyżej; `init.sh` drugi raz nic nie nadpisał; `smoke.sh`: 11/11;
- ShipScope → „Sign in with the suite” → strona logowania realmu `suite` z klientem `di-release` i Google;
- tf → pdi (`gate.requested` podpisane, przez `https://pdi.suite.test`) → pozycja skrzynki → pdi → DI Channels
  (`/pdi/waiting`, podpis przyjęty) → Slack (fikcyjny, więc 502 — koniec próby);
- DI Definition → pdi (`decision.recorded`) → `DEC-0001`; agent suity (`private_key_jwt`, `viewer`) przez
  `https://mcp.suite.test/mcp`: 20 narzędzi do odczytu, `find_decisions` znalazł `DEC-0001`;
- `backup.sh` + `restore-check.sh`: realm `suite`, ShipScope na 52 migracjach, 1 decyzja w rejestrze.

Druga część tego samego dnia — DI Definition i DI Release Control dołączone do działającej suity tak, jak opisuje
„Aktualizacja”: `init.sh` dobrał wspólne sekrety z istniejących stron i powiązał adresy, `db-init.sh` dodał dwie
bazy (drugi raz: bez zmian), `configure` przyjął nowe adresy powrotu; `smoke.sh` 15/15; logowanie przez suitę w obu
dochodzi do strony realmu `suite` z ich klientem; `/di-question` w Slacku (podpisany jak Slack) → DI Channels → DI
Definition: pytanie dodane do PAY-123; kopia pięciu baz odtworzona.

Trzecia część: obrazy pod nazwami z GHCR (`ghcr.io/dbqm45/…:local`, lokalnie przemianowane, bo publikacja ruszy
dopiero po scaleniu PR-ów produktów) — wszystkie kontenery odtworzone, `smoke.sh` 15/15.

Czwarta część (2026-12-01), aktualizacja działającej suity do pakietów i Connections: `init.sh` dodał tylko brakujące
wartości (sekrety czterech par konsola–aplikacja, `APP_URL_*`), niczego nie nadpisał; di-identity zastosowało migrację
`004`; `smoke.sh` 15/15; konsola zapytała z kontenera wszystkie cztery aplikacje przez Caddy i każda odpowiedziała
podpisanym stanem (DI Channels: Slack połączony, DI Decision: GitHub bez tokenu, DI Definition: Atlassian
niepołączony, DI Release: przestrzeń nie powiązana z organizacją); kopia i `restore-check.sh` przeszły. Na czas próby
aplikacje ufały lokalnemu CA Caddy przez nadpisanie compose spoza repo (`NODE_EXTRA_CA_CERTS`); na serwerze to
certyfikaty Let's Encrypt.

Powtórzenie próby: `CADDY_GLOBAL_OPTIONS=local_certs` w `.env`, domeny `*.suite.test` w `/etc/hosts` (127.0.0.1),
po pierwszym starcie Caddy `scripts/rehearsal-ca.sh`, potem `docker compose -f compose.yaml -f rehearsal/compose.yaml
up -d`. Nakładka sprawia, że aplikacje ufają lokalnemu CA Caddy: usługi w Node przez `NODE_EXTRA_CA_CERTS`, pdi w
Pythonie przez `SSL_CERT_FILE`. `smoke.sh` i `monitor.sh` dostają to CA przez `SMOKE_CACERT=rehearsal/ca/root.crt` i
`MONITOR_CACERT`, a `agent-check.mjs` przez `NODE_EXTRA_CA_CERTS`. Na serwerze żadne z tych ustawień nie jest
potrzebne.

Piąta część (2026-12-01): Keycloak 26.4 → 26.7 na działającej suicie (krok 1 planu ról per organizacja w
`dbqm45/di-identity`): baza Keycloak zaktualizowana przy starcie, `configure` przeszedł, `smoke.sh` 15/15, strona
logowania realmu dla `di-release` i `di-admin`, konsola dalej dostaje stan połączeń od czterech aplikacji.

Szósta część (2026-12-01): role per organizacja na działającej suicie, z obrazami z `main` wszystkich aplikacji
(di-identity 0.1.23, DI Release 0.2.78, DI Release Control 0.7.8, DI Definition 0.1.77, pdi i DI Channels z `main`).
`configure` usunął własny mapper `organization` ze scope `suite-identity`. `roles migrate` wypisał jedną rolę do
przeniesienia (agent `agent-tomasz-acme`, `di-decision:viewer` → `acme`), `apply` ją przeniósł, a kolejne
uruchomienie zakończyło się komunikatem „nothing to move”. Token agenta (`private_key_jwt`) z `organization:*` niesie
rolę tylko pod `organization.acme.resource_access` i ma `di-decision` w `aud`; bez tego zakresu nie niesie żadnej
roli. Claim był taki sam w 10 tokenach na 10. MCP pdi przyjął ten token: `find_decisions` odpowiada, a zapis kończy
się odmową „Agents only read” (DI4). Logowanie w di-admin, DI Release, DI Release Control i DI Definition prowadzi do
realmu `suite` z `organization:*`. `smoke.sh` przeszedł 15 z 15 sprawdzeń, a konsola dostaje podpisany stan połączeń
od czterech aplikacji. Nadpisanie z CA (dotąd spoza repo) nie obejmowało `release-control-api` ani pdi: Release
Control nie czytał metadanych OIDC, a MCP odrzucał każdy token. Teraz nakładka jest w repo (`rehearsal/compose.yaml`,
`scripts/rehearsal-ca.sh`) i obejmuje wszystkie usługi, które łączą się przez https. Po próbie powstały też
`scripts/suite-check.sh` i `scripts/agent-check.mjs` (sekcja „Sprawdzenie całości”) oraz sprawdzenie zakresu
logowania w `smoke.sh`; na próbie: smoke 19/19, `suite-check` i `agent-check` bez błędów.

Siódma część (2026-12-01): pełna sekwencja z „Pierwsze wdrożenie” i „Sprawdzenie całości”, z obrazami z `main` po
scaleniu kart MCP Apps w pdi i poprawek DI Release 0.2.79, z nakładką `rehearsal/compose.yaml`. `init.sh` uruchomiony
drugi raz niczego nie nadpisał. Wszystkie 12 kontenerów działa. `configure` przeszedł bez błędów. `roles migrate`
zakończył się komunikatem „nothing to move”. `smoke.sh` przeszedł 19 z 19 sprawdzeń. `suite-check.sh acme` bez
błędów: cztery aplikacje odpowiadają konsoli, DI Release dochodzi do pdi (405). `agent-check.mjs` przeszedł 9 z 9.
`backup.sh` i `restore-check.sh` przeszły: realm `suite`, ShipScope na 52 migracjach, schematy DI Definition i DI
Release Control, 1 decyzja. `monitor.sh` zgłosił tylko certyfikaty lokalnego CA Caddy, które wygasają w ciągu 14 dni;
to oczekiwane w próbie. Na serwerze zostaje sprawdzić to, czego próba nie może: Let's Encrypt, logowanie prawdziwym
kontem Google i ruch DI Release → pdi przez publiczny adres.

Znalezione i poprawione przy czwartej części: w sieci `suite` alias na Caddy miała tylko domena di-identity, więc
aplikacje nie znajdowały się nawzajem po publicznych nazwach (konsola → aplikacje, pdi → DI Channels, DI Channels →
DI Definition); teraz aliasy mają wszystkie domeny suity, a ruch między aplikacjami nie wychodzi z maszyny.

Znalezione i poprawione przy próbie: DI Channels wymaga `SUITE_ISSUER`, `SUITE_CLIENT_SECRET` i `DI_IDENTITY_URL`
razem (i https), więc ustawia je razem `suite-secrets.sh`; `identity-admin` potrzebuje loginu administratora
Keycloak i katalogu `agent-keys/`; Postgres montuje katalog `postgres/`, nie plik (montaż pliku zostawia w kontenerze
starą wersję po `git pull`); DI Definition z dostawcą AI wymaga modelu, więc AI jest domyślnie wyłączone; DI Release
Control nie startuje bez logowania, stąd kolejność w kroku 4.
