# Suita na Hetzner Cloud krok po kroku

Od zera do działającej suity pod własnym adresem. Kroki 1–9 dają suitę z logowaniem przez Google; GitHub, Atlassian,
Slack i AI dochodzą w kroku 10, kopie i monitoring w kroku 11. Każdy krok kończy się sprawdzeniem: nie idź dalej, dopóki
nie przejdzie.

W przykładach domena suity to `suite.twojadomena.pl`, a organizacja ma alias `moja-firma`. Wstaw swoje.

## 1. Domena

Potrzebna jest domena, w której możesz dodawać rekordy DNS (u rejestratora albo w darmowym Hetzner DNS). Wystarczy
poddomena domeny, którą już masz: aplikacje będą pod `id.suite.twojadomena.pl`, `shipscope.suite.twojadomena.pl` itd.

## 2. Konto i klucz SSH

1. Załóż konto na <https://console.hetzner.cloud> i utwórz projekt (np. „di-suite”).
2. Na swoim komputerze utwórz klucz SSH, jeśli go nie masz, i wyświetl jego część publiczną:

   ```sh
   ssh-keygen -t ed25519 -C di-suite
   cat ~/.ssh/id_ed25519.pub
   ```

3. W projekcie: **Security → SSH keys → Add SSH key**, wklej tę linię.

## 3. Firewall i serwer

1. **Firewalls → Create Firewall**, reguły przychodzące (Inbound), TCP:
   - `22` (SSH) — najlepiej tylko z Twojego adresu IP;
   - `80` i `443` — z każdego adresu (Let's Encrypt i użytkownicy).
2. **Servers → Add Server**:
   - lokalizacja w UE (Falkenstein, Norymberga albo Helsinki);
   - obraz **Ubuntu 24.04**;
   - typ z procesorem **x86 (Intel/AMD), nie Arm**: obrazy suity są tylko dla `amd64`; **8 GB RAM** (Keycloak sam
     zajmuje 1–2 GB), dysk 80 GB lub więcej;
   - **IPv4** włączone (część klientów i usług nie ma IPv6);
   - SSH key z kroku 2, firewall z punktu 1;
   - Backups (kopie całej maszyny, ok. +20% ceny) — zalecane jako druga warstwa obok kopii z kroku 11.
3. Zapisz adres IPv4 serwera (dalej `<IP>`).

Sprawdzenie: `ssh root@<IP>` loguje bez hasła.

## 4. Rekordy DNS

U dostawcy DNS dodaj osiem rekordów **A** wskazujących na `<IP>`:

| Nazwa | Po co |
|---|---|
| `id.suite` | logowanie (Keycloak) i Admin Console |
| `shipscope.suite` | DI Release |
| `pdi.suite` | odbiornik zdarzeń DI Decision |
| `mcp.suite` | serwer MCP DI Decision |
| `decide.suite` | konsola DI Decision |
| `channels.suite` | DI Channels (Slack) |
| `definition.suite` | DI Definition |
| `control.suite` | DI Release Control |

Zamiast ośmiu rekordów może być jeden `*.suite` (wildcard); Caddy i tak pobiera certyfikat dla każdej nazwy osobno.

Sprawdzenie (na swoim komputerze, po kilku minutach): każde z poleceń wypisuje `<IP>`.

```sh
for h in id shipscope pdi mcp decide channels definition control; do dig +short $h.suite.twojadomena.pl; done
```

## 5. Docker na serwerze

```sh
ssh root@<IP>
apt-get update && apt-get -y upgrade
apt-get install -y ca-certificates curl git unattended-upgrades
curl -fsSL https://get.docker.com -o get-docker.sh && sh get-docker.sh   # oficjalny skrypt Dockera
```

Sprawdzenie: `docker compose version` wypisuje wersję Compose v2.

## 6. To repo i sekrety

```sh
git clone https://github.com/dbqm45/di-deploy /opt/di-deploy && cd /opt/di-deploy
scripts/init.sh
```

`init.sh` tworzy `.env` i `env/`, losuje hasła i klucze, a na końcu wypisuje, co trzeba uzupełnić ręcznie. Teraz:

1. W `.env` (`nano .env`) ustaw osiem domen (`ID_DOMAIN=id.suite.twojadomena.pl` itd.) i
   `SUITE_ORGANIZATION=moja-firma`. Wersje aplikacji (`*_TAG`) są już przypięte do bieżącego wydania suity.
2. Uruchom `scripts/init.sh` jeszcze raz: wpisze adresy między aplikacjami i adresy powrotu logowania. Nigdy nie
   nadpisuje wartości, które już są.

## 7. Klient Google (logowanie)

1. <https://console.cloud.google.com> → nowy projekt (np. „di-suite”).
2. **APIs & Services → OAuth consent screen** (Google Auth Platform): typ **External**, nazwa aplikacji, Twój
   e-mail kontaktowy. Dopóki aplikacja jest w trybie **Testing**, logować się mogą tylko konta z listy **Test users**:
   dodaj tam siebie (i kolejne osoby). Zakresy `openid`, `email`, `profile` nie wymagają weryfikacji Google.
3. **Clients → Create client** → **Web application** → **Authorized redirect URIs**:
   `https://id.suite.twojadomena.pl/realms/suite/broker/google/endpoint`.
4. Skopiuj Client ID i Client secret do `env/identity.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`).

## 8. Start

```sh
cd /opt/di-deploy
docker compose pull
scripts/init.sh                                          # klucze pieczętowania ShipScope z jego obrazu
docker compose up -d db caddy keycloak identity          # najpierw tożsamość
docker compose --profile admin run --rm identity-admin configure
scripts/suite-secrets.sh                                 # sekrety klientów do aplikacji
docker compose up -d                                     # reszta
scripts/smoke.sh
```

Pierwszy start Caddy pobiera osiem certyfikatów Let's Encrypt (do minuty); gdy `smoke.sh` zgłasza TLS, odczekaj chwilę
i powtórz. Certyfikat nie przyjdzie, jeśli rekord DNS nie wskazuje na serwer albo port 80 jest zamknięty
(`docker compose logs caddy`).

Sprawdzenie: `smoke.sh` bez błędów, a `docker compose ps` pokazuje wszystkie usługi jako `running`/`healthy`.
Pod `https://shipscope.suite.twojadomena.pl` jest strona DI Release.

## 9. Organizacja i pierwszy administrator

```sh
docker compose --profile admin run --rm identity-admin org create moja-firma "Moja firma"
```

Domenę organizacji (trzeci argument, np. `twojafirma.pl`) podaj tylko przy kontach Google Workspace: osoby z tej
domeny trafiają do organizacji same. Konto `@gmail.com` nie ma domeny firmy, więc dodaje się je ręcznie:

1. Zaloguj się raz: `https://id.suite.twojadomena.pl/admin` → logowanie przez Google. Konsola jeszcze Cię nie wpuści
   (brak roli) — to oczekiwane; ważne, że konto powstało.
2. Na serwerze:

   ```sh
   docker compose --profile admin run --rm identity-admin org add-member moja-firma <twój e-mail>
   docker compose --profile admin run --rm identity-admin role grant di-admin:admin <twój e-mail> --org moja-firma
   scripts/suite-check.sh moja-firma
   ```

3. Wyloguj się i zaloguj ponownie w `https://id.suite.twojadomena.pl/admin`.

Sprawdzenie: Admin Console pokazuje organizację „Moja firma”; strona Applications ma adresy wszystkich aplikacji.
Role w pozostałych aplikacjach nadajesz od teraz w konsoli (People) albo `role grant`, np.
`di-release:admin`, `di-decision:admin`, `di-channels:admin`.

Od tego kroku suita działa pod Twoim adresem.

## 10. Połączenia z narzędziami

Każde osobno, w dowolnej kolejności; po każdym `docker compose up -d` i `scripts/smoke.sh`.

- **DI Release ↔ GitHub i Jira:** GitHub App i aplikacja Atlassian, wartości w `env/shipscope.env` (klucz prywatny
  w jednej linii, nowe linie jako `\n`). Opis pól: `dbqm45/evdt-service-shipscope`, `server/SETUP.pl.md`.
- **DI Definition ↔ Confluence i Jira:** aplikacja Atlassian, pierwszy właściciel (`CI_BOOTSTRAP_EMAIL`) i poczta w
  `env/definition.env`.
- **DI Channels ↔ Slack:** aplikacja Slack wg `dbqm45/di-channels` `slack-setup.md` z adresami
  `https://channels.suite.twojadomena.pl/…`; token i sekret podpisu w `env/channels.env`. Propozycje i podsumowania
  potrzebują `ANTHROPIC_API_KEY` tamże.
- **DI Decision ↔ tf:** sekret nadawcy tf z `env/pdi.env` wpisujesz w ustawieniach fabryki; konsola decyzji jest pod
  `https://decide.suite.twojadomena.pl`.

Sprawdzenie: strona Connections w Admin Console pokazuje każde połączenie jako połączone.

## 11. Po starcie

1. **Stały administrator Keycloak** zamiast tymczasowego, przez tunel SSH (README, „Pierwsze wdrożenie”, krok 5).
2. **Kopie zapasowe** codziennie z crona (`crontab -e`) i pierwsza próba odtworzenia:

   ```sh
   15 3 * * * cd /opt/di-deploy && scripts/backup.sh >> backups/backup.log 2>&1
   ```

   Poza maszynę: Hetzner Storage Box, adres w `BACKUP_REMOTE` w `.env`. Potem `scripts/restore-check.sh`, i dalej
   raz na kwartał.
3. **Monitorowanie:** webhook Slacka na alarmy (`ALERT_WEBHOOK_URL`) i „dead man's switch”, np. healthchecks.io
   (`MONITOR_PING_URL`), w `.env`; w cronie:

   ```sh
   */5 * * * * cd /opt/di-deploy && mkdir -p monitor && scripts/monitor.sh >> monitor/monitor.log 2>&1
   ```

4. **Agent przez MCP** (opcjonalnie): `scripts/agent-check.mjs` na swoim komputerze (README, „Sprawdzenie całości”).

## Aktualizacja wersji

Nowe wydanie suity (`suite.yaml` w `dbqm45/di-contract`): `git pull`, nowe `*_TAG` w `.env`, potem
`docker compose pull && docker compose up -d` i `scripts/smoke.sh` (README, „Aktualizacja”).
