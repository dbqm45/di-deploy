# Suita na Hetzner Cloud krok po kroku

Od zera do działającej suity pod własnym adresem. Kroki 1–9 dają suitę z logowaniem przez Google; GitHub, Atlassian,
Slack i AI dochodzą w kroku 10, kopie i monitoring w kroku 11. DI Release i DI Channels startują dopiero z kluczami z
kroku 10 (GitHub App, aplikacja Slack); do tego czasu restartują się, a `smoke.sh` zgłasza je jako błędy. Każdy krok kończy się sprawdzeniem: nie idź dalej, dopóki
nie przejdzie.

W przykładach domena suity to `suite.twojadomena.pl`, a organizacja ma alias `moja-firma`. Wstaw swoje.

## 1. Domena

Potrzebna jest domena, w której możesz dodawać rekordy DNS (u rejestratora albo w darmowym Hetzner DNS). Wystarczy
poddomena domeny, którą już masz: aplikacje będą pod `id.suite.twojadomena.pl`, `shipscope.suite.twojadomena.pl` itd.

Nazwy adresów są dowolne: każdą bierze się z jednej zmiennej w `.env` (`ID_DOMAIN`, `SHIPSCOPE_DOMAIN`, …), więc mogą
to być np. nazwy produktów (`identity.`, `release.`, `decision.`). Wybierz je przed krokiem 7: trafiają do klienta
Google, a później do aplikacji Slack i GitHub App, więc zmiana oznacza poprawki w kilku miejscach.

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
   - `22` (SSH) — z każdego adresu, jeśli wdrażasz z GitHub (runnery GitHub mają zmienne adresy; „Wdrożenie z
     GitHub”); bez tego wystarczy Twój adres IP. Serwer wpuszcza wtedy tylko kluczem (punkt 4);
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
4. **Tylko klucz SSH.** Na serwerze z 2026-12-08 logowanie hasłem było mimo klucza włączone. Plik z przedrostkiem
   `00-` wygrywa z innymi z `sshd_config.d/` (sshd bierze pierwszą wartość):

   ```sh
   printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/00-no-password.conf
   sshd -t && systemctl reload ssh
   sshd -T | grep -Ei '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin)'
   ```

   Oczekiwane: `passwordauthentication no`, `kbdinteractiveauthentication no`, `permitrootlogin without-password`.
   Nie zamykaj sesji, zanim w drugim oknie `ssh root@<IP> 'echo ok'` nie wypisze `ok`; w razie problemu cofnięcie:
   `rm /etc/ssh/sshd_config.d/00-no-password.conf && systemctl reload ssh`.

Sprawdzenie: `ssh root@<IP>` loguje bez hasła, a `sshd -T` jak wyżej.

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

Opcjonalnie dziewiąty rekord A na sam adres suity (np. `suite.twojadomena.pl`, a dla całej domeny `@`) z
`ROOT_DOMAIN` w `.env` (krok 6): kto tam wejdzie, trafia na logowanie suity i do Admin Console.

Sprawdzenie (na swoim komputerze, po kilku minutach): każde z poleceń wypisuje `<IP>`.

```sh
for h in id shipscope pdi mcp decide channels definition control; do dig +short $h.suite.twojadomena.pl; done
```

## 5. Docker na serwerze

```sh
ssh root@<IP>
apt-get update && apt-get -y upgrade
apt-get install -y ca-certificates curl git unattended-upgrades
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile \
  && echo '/swapfile none swap sw 0 0' >> /etc/fstab                     # zapas pamięci przy starcie Keycloak i Node
curl -fsSL https://get.docker.com -o get-docker.sh && sh get-docker.sh   # oficjalny skrypt Dockera
```

Nie instaluj `docker.io` z Ubuntu, które podpowiada system: nie ma `docker compose` w wersji 2.

Sprawdzenie: `docker compose version` wypisuje wersję Compose (v2 lub nowszą), a `free -h` swap 4 GB.

## 6. To repo i sekrety

```sh
git clone https://github.com/dbqm45/di-deploy /opt/di-deploy && cd /opt/di-deploy
scripts/init.sh
```

`init.sh` tworzy `.env` i `env/`, losuje hasła i klucze, a na końcu wypisuje, co trzeba uzupełnić ręcznie. Teraz:

1. W `.env` (`nano .env`) ustaw osiem domen (`ID_DOMAIN=id.suite.twojadomena.pl` itd.), opcjonalnie `ROOT_DOMAIN`
   (adres samej suity, przekierowany na logowanie) i `SUITE_ORGANIZATION=moja-firma`. Wersje aplikacji (`*_TAG`) są już przypięte do bieżącego wydania suity.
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
docker compose logs keycloak | grep -i 'started in'      # poczekaj, aż Keycloak wstanie (ok. minuty)
docker compose --profile admin run --rm identity-admin configure
scripts/suite-secrets.sh                                 # sekrety klientów do aplikacji
docker compose up -d                                     # reszta
scripts/smoke.sh
```

Pierwszy start Caddy pobiera osiem certyfikatów Let's Encrypt (do minuty); gdy `smoke.sh` zgłasza TLS, odczekaj chwilę
i powtórz. Certyfikat nie przyjdzie, jeśli rekord DNS nie wskazuje na serwer albo port 80 jest zamknięty
(`docker compose logs caddy`).

Sprawdzenie: `smoke.sh` bez błędów poza DI Release i DI Channels (bez kluczy z kroku 10: `docker compose logs
shipscope-web channels` mówi `GITHUB_APP_CLIENT_ID is not set` i `SLACK_SIGNING_SECRET is not set`). Do kroku 10
można je zatrzymać: `docker compose stop shipscope-web shipscope-worker channels`.

## 9. Organizacja i pierwszy administrator

```sh
docker compose --profile admin run --rm identity-admin org create moja-firma "Moja firma"
docker compose --profile admin run --rm identity-admin org invite-admin moja-firma
```

Domenę organizacji (trzeci argument `org create`, np. `twojafirma.pl`) podaj tylko przy kontach Google Workspace:
osoby z tej domeny trafiają do organizacji same.

`org invite-admin` wypisuje jednorazowy link z rolą `di-admin:admin`, ważny 7 dni, tylko raz i tylko na ekran: nie
wklejaj go do logów ani zgłoszeń. Kto go otworzy i się zaloguje, zostaje administratorem organizacji, więc wyślij go
tylko właściwej osobie (albo otwórz sam, gdy to Twoja organizacja). Administrator widzi link na stronie Invitations
i może go odwołać.

1. Gdy osoba loguje się przez Google, a klient Google jest w trybie Testing, najpierw dopisz ją do Test users.
2. Osoba otwiera link, loguje się raz i od razu jest administratorem; „Open your start page” prowadzi do konsoli.
3. `scripts/suite-check.sh moja-firma`

Zapas, gdy link nie wchodzi w grę: osoba loguje się raz w `https://id.suite.twojadomena.pl/admin` (konsola jej
jeszcze nie wpuści), a potem na serwerze:

```sh
docker compose --profile admin run --rm identity-admin org add-member moja-firma <e-mail>
docker compose --profile admin run --rm identity-admin role grant di-admin:admin <e-mail> --org moja-firma
```

i loguje się ponownie, najlepiej w oknie prywatnym (stara sesja pokazuje „Your suite account is in no organization”).

Sprawdzenie: Admin Console pokazuje organizację „Moja firma”; strona Applications ma adresy wszystkich aplikacji.
Role w pozostałych aplikacjach nadajesz od teraz w konsoli (People) albo `role grant`, np.
`di-release:admin`, `di-decision:admin`, `di-channels:admin`.

Od tego kroku suita działa pod Twoim adresem.

## 10. Połączenia z narzędziami

Każde osobno, w dowolnej kolejności; po każdym `docker compose up -d` i `scripts/smoke.sh`. Bez dwóch pierwszych
DI Release i DI Channels nie startują.

- **DI Release ↔ GitHub i Jira:** GitHub App (wymagana do startu, niżej) i aplikacja Atlassian (opcjonalna), wartości w
  `env/shipscope.env`. Opis pól: `dbqm45/evdt-service-shipscope`, `server/SETUP.pl.md`.
- **DI Definition ↔ Confluence i Jira:** aplikacja Atlassian, pierwszy właściciel (`CI_BOOTSTRAP_EMAIL`) i poczta w
  `env/definition.env`.
- **DI Channels ↔ Slack:** aplikacja Slack (wymagana do startu, niżej). Propozycje i podsumowania potrzebują
  `ANTHROPIC_API_KEY` w `env/channels.env` (opcjonalnie).
- **DI Decision ↔ tf:** sekret nadawcy tf z `env/pdi.env` wpisujesz w ustawieniach fabryki; konsola decyzji jest pod
  `https://decide.suite.twojadomena.pl`.

Sprawdzenie: strona Connections w Admin Console pokazuje każde połączenie jako połączone.

Wartości sekretne wpisuj na serwerze poleceniem `read -rsp` (nie widać ich przy wklejaniu i nie trafiają do historii
powłoki), nigdy w czacie ani w zgłoszeniu.

### GitHub App (DI Release)

1. github.com → awatar → **Settings → Developer settings → GitHub Apps → New GitHub App**:
   - **Homepage URL** `https://shipscope.suite.twojadomena.pl`;
   - **Callback URL** (adres powrotu OAuth, „redirect URI”) `https://shipscope.suite.twojadomena.pl/auth/github/callback`;
   - **Request user authorization (OAuth) during installation** odznaczone;
   - **Setup URL** `https://shipscope.suite.twojadomena.pl/github/setup`, **Redirect on update** zaznaczone;
   - **Webhook** aktywny, URL `https://shipscope.suite.twojadomena.pl/webhooks/github`, sekret z polecenia niżej;
   - **Repository permissions**, wszystkie Read-only: Deployments, Contents, Actions (opcjonalnie), Metadata;
   - **Subscribe to events:** Deployment status; instalacja **Only on this account**.

   Sekret webhooka (na serwerze; wypisuje go raz, do wklejenia w GitHubie):

   ```sh
   s=$(openssl rand -hex 32); sed -i "s|^GITHUB_APP_WEBHOOK_SECRET=.*|GITHUB_APP_WEBHOOK_SECRET=$s|" env/shipscope.env; echo "$s"; unset s
   ```

2. Na stronie aplikacji: **App ID** i **Client ID** w zakładce **General**; **Client secret** (Generate a new client
   secret, widoczny raz) i **Private key** (pobiera plik `.pem`) w zakładce **Credentials** (w starszym układzie
   GitHuba oba są w General). Slug to końcówka adresu `github.com/apps/<slug>`.
3. Plik `.pem` na serwer, **z terminala na swoim komputerze** (nie z sesji SSH na serwerze); macOS ukrywa rozszerzenie
   `.pem` w Finderze, a `find ~ -name '*private-key*'` znajdzie plik:

   ```sh
   scp <ścieżka>/<slug>.<data>.private-key.pem root@<IP>:/root/github-app.pem
   ```

4. Na serwerze, w `/opt/di-deploy`: klucz w jednej linii (nowe linie jako `\n`), potem pozostałe wartości:

   ```sh
   python3 - <<'EOF'
   import pathlib, re
   key = pathlib.Path('/root/github-app.pem').read_text().strip().replace('\n', '\\n')
   p = pathlib.Path('env/shipscope.env')
   p.write_text(re.sub(r'(?m)^GITHUB_APP_PRIVATE_KEY=.*$', lambda m: 'GITHUB_APP_PRIVATE_KEY=' + key, p.read_text()))
   EOF
   rm /root/github-app.pem
   read -rp 'App ID: ' a; read -rp 'Slug: ' g; read -rp 'Client ID: ' c; read -rsp 'Client secret: ' s; echo
   sed -i -e "s|^GITHUB_APP_ID=.*|GITHUB_APP_ID=$a|" -e "s|^GITHUB_APP_SLUG=.*|GITHUB_APP_SLUG=$g|" \
     -e "s|^GITHUB_APP_CLIENT_ID=.*|GITHUB_APP_CLIENT_ID=$c|" -e "s|^GITHUB_APP_CLIENT_SECRET=.*|GITHUB_APP_CLIENT_SECRET=$s|" env/shipscope.env
   unset a g c s
   docker compose up -d shipscope-web shipscope-worker
   ```

5. W DI Release (`https://shipscope.suite.twojadomena.pl`, logowanie przez suitę): pierwsza przestrzeń, w **Settings →
   General** organizacja suity (`moja-firma`), w **Settings → GitHub** instalacja aplikacji na wybranych
   repozytoriach i **Track repository**. Rola `di-release:admin` w suicie (`role grant`) daje dostęp kolejnym osobom.

Sprawdzenie: każda z sześciu zmiennych ma wartość, a `smoke.sh` przechodzi dla DI Release (zaraz po starcie może
jeszcze zgłosić 502; powtórz po kilku sekundach):

```sh
for k in GITHUB_APP_ID GITHUB_APP_SLUG GITHUB_APP_CLIENT_ID GITHUB_APP_CLIENT_SECRET GITHUB_APP_PRIVATE_KEY GITHUB_APP_WEBHOOK_SECRET; do printf '%s ' $k; grep -c "^$k=.\+" env/shipscope.env; done
```

DI Release pokazuje wdrożenia z GitHub Deployments (workflow z `environment:`). Usługi wdrażane tylko przez to repo
takich wpisów nie zostawiają, więc ich macierz zostaje pusta.

### GitHub App (DI Decision)

DI Decision uruchamia fazy tf w repozytorium produktu i czyta z niego pliki zmiany własną aplikacją GitHub, nie
tokenem osobistym (dbqm45/pdi, `docs/plan-github-app-suity.md`, krok 1). Każde wywołanie dostaje token na godzinę,
tylko dla tego repozytorium i tylko z potrzebnym uprawnieniem.

1. github.com → awatar → **Settings → Developer settings → GitHub Apps → New GitHub App** (uprawnienia jak
   w `deploy/github-app-manifest.json` w dbqm45/pdi):
   - **GitHub App name** np. `DI Decision (moja-firma)`, **Homepage URL** `https://decide.suite.twojadomena.pl`;
   - bez Callback URL i Setup URL; **Webhook → Active** odznaczone;
   - **Repository permissions:** Actions: Read and write; Contents: Read-only; Pull requests: Read-only; Metadata:
     Read-only (GitHub zaznacza sam); nic więcej;
   - instalacja **Only on this account**.
2. Na stronie aplikacji: **App ID** w zakładce **General**, **Private key** (Generate a private key, pobiera `.pem`).
3. **Install App** → konto z repozytorium produktu → **Only select repositories** → tylko repozytorium z
   `PDI_DISPATCH_REPO`.
4. Plik `.pem` na serwer z terminala na swoim komputerze (`scp <plik>.pem root@<IP>:/root/di-decision.pem`), potem na
   serwerze, w `/opt/di-deploy`:

   ```sh
   read -rp 'App ID: ' a; export a
   python3 - <<'EOF'
   import os, pathlib, re
   key = pathlib.Path('/root/di-decision.pem').read_text().strip().replace('\n', '\\n')
   p = pathlib.Path('env/pdi.env'); text = p.read_text()
   for name, value in (('PDI_GITHUB_APP_ID', os.environ['a']), ('PDI_GITHUB_APP_PRIVATE_KEY', key)):
       line = f'{name}={value}'  # plik sprzed tej wersji nie ma tych zmiennych: wtedy dopisuje je na końcu
       text, n = re.subn(rf'(?m)^{name}=.*$', lambda m: line, text)
       text = text if n else text.rstrip('\n') + '\n' + line + '\n'
   p.write_text(text)
   EOF
   unset a; rm /root/di-decision.pem
   docker compose up -d pdi-receiver pdi-mcp pdi-console
   ```

Sprawdzenie: obie zmienne mają wartość, a w Admin Console (Connections) GitHub przy DI Decision jest `connected`;
pierwsza decyzja na bramce uruchamia fazę (w stanie zmiany `dispatch.status: sent`). `PDI_GITHUB_TOKEN`
i `PDI_GITHUB_READ_TOKEN` z aplikacją nie są potrzebne; wyczyść je, gdy faza ruszy przez aplikację.

```sh
for k in PDI_GITHUB_APP_ID PDI_GITHUB_APP_PRIVATE_KEY; do printf '%s ' $k; grep -c "^$k=.\+" env/pdi.env; done
```

### Aplikacja Slack (DI Channels)

1. Przestrzeń Slacka (slack.com/get-started; plan Free wystarcza). Konto zakładaj na ten sam e-mail, którym logujesz
   się do suity: DI Channels łączy osobę ze Slacka z osobą w suicie po adresie e-mail.
2. Manifest z adresami suity (na serwerze, w `/opt/di-deploy`; wersja obrazu z `.env`):

   ```sh
   curl -fsSL "https://raw.githubusercontent.com/dbqm45/di-channels/v$(sed -n 's/^DI_CHANNELS_TAG=//p' .env)/slack/manifest.yaml" \
     | sed "s/PUBLIC_URL/$(sed -n 's/^CHANNELS_DOMAIN=//p' .env)/g"
   ```

3. api.slack.com/apps → **Create New App → From a manifest** → przestrzeń → zakładka **YAML**, wklej wynik. Ostrzeżenie
   o niezweryfikowanym adresie zdarzeń jest teraz oczekiwane. Potem **Install to Workspace → Allow**.
4. **Basic Information → App Credentials → Signing Secret** i **OAuth & Permissions → Bot User OAuth Token**
   (`xoxb-…`; App-Level Token `xapp-…` nie jest potrzebny). Na serwerze:

   ```sh
   read -rsp 'Signing Secret: ' a; echo; read -rsp 'Bot token (xoxb-…): ' b; echo
   sed -i -e "s|^SLACK_SIGNING_SECRET=.*|SLACK_SIGNING_SECRET=$a|" -e "s|^SLACK_BOT_TOKEN=.*|SLACK_BOT_TOKEN=$b|" env/channels.env; unset a b
   docker compose up -d channels
   ```

5. W aplikacji Slack **Event Subscriptions** → przy Request URL **Retry** → **Verified** → **Save Changes**.

Sprawdzenie: `smoke.sh` przechodzi dla DI Channels, a `/di-question` podpowiada się w Slacku.

## 11. Po starcie

1. **Stały administrator Keycloak** zamiast tymczasowego `admin` z pierwszego startu. Bez konsoli i tunelu: `kcadm` w
   kontenerze tworzy konto `suite-admin` z losowym hasłem, które trafia tylko do `.env` (z niego korzysta też
   `identity-admin`):

   ```sh
   p=$(openssl rand -base64 24 | tr -d '/+=')
   docker compose exec -T -e NEWPASS="$p" keycloak sh -c '
   k=/opt/keycloak/bin/kcadm.sh; c="--config /tmp/kc.cfg"
   $k config credentials $c --server http://localhost:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" &&
   $k create users $c -r master -s username=suite-admin -s enabled=true &&
   $k set-password $c -r master --username suite-admin --new-password "$NEWPASS" &&
   $k add-roles $c -r master --uusername suite-admin --rolename admin &&
   rm -f /tmp/kc.cfg && echo created'
   sed -i -e "s|^KEYCLOAK_ADMIN_USERNAME=.*|KEYCLOAK_ADMIN_USERNAME=suite-admin|" -e "s|^KEYCLOAK_ADMIN_PASSWORD=.*|KEYCLOAK_ADMIN_PASSWORD=$p|" .env; unset p
   docker compose --profile admin run --rm identity-admin role grant di-admin:admin <twój e-mail> --org moja-firma
   ```

   Gdy `role grant` przeszedł (nowe konto działa), usuń tymczasowe i uruchom Keycloak z nowymi danymi:

   ```sh
   p=$(sed -n 's/^KEYCLOAK_ADMIN_PASSWORD=//p' .env)
   docker compose exec -T -e NEWPASS="$p" keycloak sh -c '
   k=/opt/keycloak/bin/kcadm.sh; c="--config /tmp/kc.cfg"
   $k config credentials $c --server http://localhost:8080 --realm master --user suite-admin --password "$NEWPASS" &&
   id=$($k get users $c -r master -q username=admin -q exact=true --fields id --format csv --noquotes) &&
   [ -n "$id" ] && $k delete users/$id $c -r master && echo "deleted admin ($id)"
   rm -f /tmp/kc.cfg'; unset p
   docker compose up -d keycloak
   ```

   Logowanie do suity wraca po ok. pół minuty (`docker compose logs keycloak | grep -i 'started in'`, potem
   `smoke.sh`). Konsola Keycloak dalej tylko przez tunel SSH (README, „Pierwsze wdrożenie”, krok 5).
2. **Kopie zapasowe:** codziennie na maszynie i na Hetzner Storage Box.
   1. Konsola Hetznera → **Storage Boxes → Create** (najmniejszy, BX11; najlepiej inna lokalizacja niż serwer), z
      hasłem. W ustawieniach boxa włącz **SSH support** (i **External reachability**, jeśli jest): bez nich SSH
      odpowiada `Permission denied ()` z pustymi nawiasami i nie przyjmuje nawet poprawnego hasła. Username ma postać
      `u123456`, adres `u123456.your-storagebox.de`.
   2. Na serwerze: klucz bez hasła tylko do kopii (cron musi go używać sam), wpis w `~/.ssh/config` (box słucha na
      porcie 23) i klucz na boxie (pyta raz o hasło boxa):

      ```sh
      ssh-keygen -t ed25519 -f /root/.ssh/storagebox -N '' -C di-backup
      cat >> /root/.ssh/config <<'EOF'
      Host storagebox
        HostName u123456.your-storagebox.de
        User u123456
        Port 23
        IdentityFile /root/.ssh/storagebox
      EOF
      ssh-copy-id -p 23 -s -i /root/.ssh/storagebox.pub u123456@u123456.your-storagebox.de
      ssh storagebox ls                                   # bez pytania o hasło
      ```

   3. Adres kopii w `.env`, pierwsza kopia, próba odtworzenia i cron:

      ```sh
      grep -q '^BACKUP_REMOTE=' .env || echo 'BACKUP_REMOTE=' >> .env
      sed -i 's|^BACKUP_REMOTE=.*|BACKUP_REMOTE=storagebox:di-suite|' .env
      scripts/backup.sh && scripts/restore-check.sh
      (crontab -l 2>/dev/null; echo '15 3 * * * cd /opt/di-deploy && scripts/backup.sh >> backups/backup.log 2>&1') | crontab -
      ```

   Sprawdzenie: `backup.sh` kończy się `backup: copied to storagebox:di-suite`, `restore-check.sh` wypisuje `ok`.
   Próbę odtworzenia powtarzaj raz na kwartał.
3. **Monitorowanie:** alarmy na prywatny kanał Slacka (np. `#alerts`: aplikacja Slack → **Incoming Webhooks** → On →
   **Add New Webhook to Workspace**; kanał musi już istnieć, inaczej nie ma go na liście) i „dead man's switch” na
   healthchecks.io (check z okresem 5 minut i zapasem 15 minut, tryb Simple). Oba adresy są sekretami:

   ```sh
   read -rsp 'Slack webhook URL: ' a; echo; read -rsp 'healthchecks ping URL: ' b; echo
   sed -i -e "s|^ALERT_WEBHOOK_URL=.*|ALERT_WEBHOOK_URL=$a|" -e "s|^MONITOR_PING_URL=.*|MONITOR_PING_URL=$b|" .env; unset a b
   mkdir -p monitor && scripts/monitor.sh
   (crontab -l; echo '*/5 * * * * cd /opt/di-deploy && mkdir -p monitor && scripts/monitor.sh >> monitor/monitor.log 2>&1') | crontab -
   ```

   Sprawdzenie: `monitor: all ok`, a check w healthchecks.io jest zielony.

4. **Agent przez MCP** (opcjonalnie): `scripts/agent-check.mjs` na swoim komputerze (README, „Sprawdzenie całości”).

## Aktualizacja wersji

Nowe wydanie suity (`suite.yaml` w `dbqm45/di-contract`): PR w tym repo z nowymi `*_TAG` w `env.example/root.env`,
merge, potem wdrożenie z GitHub (niżej). Bez workflow to samo ręcznie: `git pull`, te `*_TAG` w `.env`,
`docker compose pull && docker compose up -d` i `scripts/smoke.sh` (README, „Aktualizacja”).

## Wdrożenie z GitHub

Workflow **Deploy** (`.github/workflows/deploy.yml`) uruchamiasz ręcznie w zakładce Actions, tylko z `main`. Czeka na
zatwierdzenie w środowisku GitHub `prod`, potem łączy się z serwerem przez SSH i uruchamia `scripts/deploy.sh` z
commitem, który wdraża:
1. `git fetch` i przewinięcie do tego commita (lokalny commit na serwerze zatrzymuje wdrożenie);
2. każde `*_TAG` w `.env` dostaje wartość z `env.example/root.env` tego commita (wypisuje każdą zmianę; sekretów nie
   dotyka);
3. `docker compose pull`, `docker compose up -d` i `scripts/smoke.sh`, powtarzany do 3 minut, aż przejdzie.

Zadanie zostawia wpis GitHub Deployments ze środowiskiem `prod`. Gdy DI Release śledzi to repo (Settings → GitHub →
Track repository → `di-deploy`), pokazuje wdrożenia suity w swojej macierzy. Wydanie, które dodaje aplikację, nadal
wymaga najpierw `scripts/init.sh` ręcznie (README, „Aktualizacja”).

Przygotowanie, raz:

1. **Klucz tylko do wdrożeń** na serwerze. W `authorized_keys` dostaje wymuszone polecenie, więc nie otworzy powłoki
   i nie uruchomi niczego poza `deploy.sh`:

   ```sh
   ssh-keygen -t ed25519 -N '' -C github-deploy -f /root/.ssh/github-deploy
   printf 'command="/opt/di-deploy/scripts/deploy.sh",restrict %s\n' "$(cat /root/.ssh/github-deploy.pub)" >> /root/.ssh/authorized_keys
   ```

   Klucz prywatny przenieś do sekretu w kroku 2 przez schowek, **na swoim komputerze** (nie na serwerze; na Macu
   `pbcopy`, na Linuksie `xclip -selection clipboard`, na Windows `clip`), bo zaznaczanie myszką gubi linie i daje
   „error in libcrypto”. Do schowka trafia cały klucz, z liniami `-----BEGIN` i `-----END`:

   ```sh
   ssh root@<IP> 'cat /root/.ssh/github-deploy' | pbcopy
   ```

   Po zapisaniu sekretu: na serwerze `rm /root/.ssh/github-deploy /root/.ssh/github-deploy.pub`, na Macu wyczyść
   schowek (`printf '' | pbcopy`). Linia do `known_hosts` (klucz serwera, żeby GitHub nie łączył się z podstawionym
   hostem; cała linia: IP, `ssh-ed25519` i klucz), też prosto do schowka:

   ```sh
   ssh root@<IP> "awk -v h=<IP> '{ print h, \$1, \$2 }' /etc/ssh/ssh_host_ed25519_key.pub" | pbcopy
   ```

2. **Środowisko `prod`** w GitHub: repo `di-deploy` → Settings → Environments → New environment `prod`:
   - *Required reviewers*: Ty (przy jednej osobie wyłącz *Prevent self-review*);
   - *Deployment branches and tags*: *Selected branches and tags*, reguła `main`;
   - *Environment secrets*: `DEPLOY_SSH_KEY` = klucz prywatny z kroku 1;
   - *Environment variables*: `DEPLOY_HOST` = IP serwera, `DEPLOY_KNOWN_HOSTS` = linia z `awk`,
     `SUITE_URL` = `https://<ROOT_DOMAIN>` (link przy wdrożeniu).

3. **Próba:** Actions → Deploy → Run workflow (gałąź `main`), potem na stronie przebiegu żółty pasek „Waiting for
   review” → Review deployments → zaznacz `prod` → Approve and deploy. Na końcu logu kroku „Deploy over SSH”
   `deploy: <sha> ok`. Repo jest publiczne, więc log też: `deploy.sh` wypisuje tylko commit, wersje i wynik `smoke.sh`.

Gdy krok „Deploy over SSH” się nie uda:
- `Connection timed out`: zapora Hetznera nie wpuszcza GitHub na port 22 (krok 3, punkt 1);
- `Load key …: error in libcrypto` i `Permission denied (publickey)`: sekret `DEPLOY_SSH_KEY` nie jest całym kluczem;
  zrób nowy klucz (niżej) i skopiuj go przez schowek;
- `Host key verification failed`: `DEPLOY_KNOWN_HOSTS` nie jest linią z `awk` albo serwer ma nowy klucz hosta.

Klucz wymieniasz, usuwając jego linię (`sed -i '/github-deploy$/d' /root/.ssh/authorized_keys`) i powtarzając krok 1
oraz sekret z kroku 2.
