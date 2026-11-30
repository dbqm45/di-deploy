# di-deploy

Wdrożenie Delivery Intelligence Suite na jednej maszynie z Dockerem: `compose.yaml` z Caddy (TLS, osobna domena dla
każdej aplikacji), jednym Postgresem (osobna baza i rola dla każdej aplikacji) i aplikacjami z ich własnych obrazów.
Dostawca maszyny jest otwarty (Hetzner wg DA4a, rozważany AWS): wystarczy maszyna z Dockerem, pięć rekordów DNS
i porty 80/443.

| Aplikacja | Repo | Usługi w compose | Domena (`.env`) |
|---|---|---|---|
| DI Identity | `dbqm45/di-identity` | `keycloak`, `identity`, `identity-admin` (polecenia) | `ID_DOMAIN` |
| DI Release | `dbqm45/evdt-service-shipscope` | `shipscope-migrate`, `shipscope-web`, `shipscope-worker` | `SHIPSCOPE_DOMAIN` |
| DI Decision | `dbqm45/pdi` | `pdi-receiver`, `pdi-mcp` | `PDI_DOMAIN`, `MCP_DOMAIN` |
| DI Channels | `dbqm45/di-channels` | `channels` | `CHANNELS_DOMAIN` |

Jeszcze poza tym repo: DI Definition (`ci_for_sdlc`) i DI Release Control (`evdt-shipscope-flags`) — obie mają
obrazy, dołączą tutaj w następnym kroku; konsola DI Decision zostaje lokalna do usługi pdi (DA4).

## Co jest gdzie

| Plik | Po co |
|---|---|
| `compose.yaml` | usługi, sieć `suite`, wolumeny; tylko Caddy wystawia porty |
| `Caddyfile` | domena → usługa; konsola administracyjna Keycloak i realm `master` niedostępne z zewnątrz |
| `postgres/init.sql` | role i bazy `keycloak`, `identity`, `shipscope` (`shipscope_app` bez obchodzenia RLS) |
| `env.example/` | wzory `.env` (domeny, hasła baz) i `env/<aplikacja>.env` (sekrety każdej aplikacji osobno) |
| `scripts/init.sh` | tworzy `.env` i `env/` ze wzorów, losuje hasła i klucze; nigdy nie nadpisuje ustawionej wartości |
| `scripts/suite-secrets.sh` | sekrety klientów z Keycloak do `env/identity.env` i do aplikacji, które logują przez suitę |
| `scripts/smoke.sh` | sprawdza każdą domenę z zewnątrz, także to, co ma NIE być publiczne |
| `scripts/backup.sh`, `scripts/restore-check.sh` | kopia trzech baz i rejestru decyzji; próba odtworzenia |
| `tests/` | `npm test`: compose, Caddyfile i skrypty względem tego, czego potrzebują aplikacje (CI) |

Sekrety nigdy nie trafiają do repo: `.env`, `env/`, `backups/` i `agent-keys/` są w `.gitignore`. Klucz prywatny
pieczętowania ShipScope ma tylko jego worker (`env/shipscope-worker.env`).

## Pierwsze wdrożenie

1. **Maszyna** z Dockerem (całość ok. 4–6 GB RAM; Keycloak 1–2 GB), porty 80 i 443 otwarte. Pięć rekordów DNS
   (`id.`, `shipscope.`, `pdi.`, `mcp.`, `channels.` w swojej domenie) wskazuje na jej adres.
2. **Repozytoria obok siebie** (obrazy budują się z nich; `SRC` w `.env`, domyślnie katalog nadrzędny):

   ```sh
   for r in di-deploy di-identity evdt-service-shipscope pdi di-channels; do git clone https://github.com/dbqm45/$r; done
   cd di-deploy
   ```

3. **Sekrety:** `scripts/init.sh` tworzy pliki i losuje hasła oraz klucze, a na końcu wypisuje, co trzeba uzupełnić
   ręcznie: domeny w `.env`; klient Google (`env/identity.env`, przekierowanie
   `https://<ID_DOMAIN>/realms/suite/broker/google/endpoint`) i adresy powrotu aplikacji (`REDIRECT_*`); GitHub App
   i Atlassian (`env/shipscope.env`, klucz prywatny w jednej linii z `\n`); organizacja suity i sekrety nadawców
   (`env/pdi.env`); Slack i DI Definition (`env/channels.env`).
4. **Start:**

   ```sh
   docker compose build
   scripts/init.sh                                         # drugi raz: klucze pieczętowania ShipScope z jego obrazu
   docker compose up -d
   docker compose --profile admin run --rm identity-admin configure
   scripts/suite-secrets.sh
   docker compose up -d identity shipscope-web shipscope-worker channels
   scripts/smoke.sh
   ```

5. **Administrator Keycloak:** konsola tylko przez tunel SSH (`KC_HOSTNAME_ADMIN`, domyślnie `http://localhost:8080`):

   ```sh
   ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(docker compose ps -q keycloak)")
   ssh -L 8080:$ip:8080 <maszyna>      # na swoim komputerze; konsola: http://localhost:8080/admin/
   ```

   Tam stały administrator w realmie `master` zamiast tymczasowego; nowe hasło w `.env`.
6. **Organizacja i ludzie:** `docker compose --profile admin run --rm identity-admin org create …` i dalej wg
   README `dbqm45/di-identity` („Polecenia”). Klucz publiczny agenta kładzie się w `agent-keys/`.
7. **Kopie zapasowe** z crona i pierwsza próba odtworzenia:

   ```sh
   15 3 * * * cd /opt/di-deploy && scripts/backup.sh >> backups/backup.log 2>&1
   ```

   `BACKUP_REMOTE` (np. Hetzner Storage Box albo S3 przez rsync) kopiuje je poza maszynę. Po pierwszej kopii i co
   kwartał: `scripts/restore-check.sh`.

**Do sprawdzenia na prawdziwej maszynie** (próba niżej nie mogła tego zrobić): ShipScope wysyła zdarzenia do pdi
przez publiczny adres (`safeFetch` odrzuca adresy prywatne, więc nie przez sieć compose); z kontenera
`docker compose exec shipscope-web wget -qO- https://<PDI_DOMAIN>/` musi dojść do odbiornika (odpowiedź 405).

## Aktualizacja

`git pull` w repo aplikacji, potem `docker compose build <usługa> && docker compose up -d` i `scripts/smoke.sh`.
ShipScope sam uruchamia migracje przed nowym kodem (`shipscope-migrate`). Obrazy z rejestru zamiast budowania na
maszynie — następny krok (tagi `*_TAG` w `.env` już są).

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

Znalezione i poprawione przy próbie: DI Channels wymaga `SUITE_ISSUER`, `SUITE_CLIENT_SECRET` i `DI_IDENTITY_URL`
razem (i https), więc ustawia je razem `suite-secrets.sh`; `identity-admin` potrzebuje loginu administratora
Keycloak i katalogu `agent-keys/`.
