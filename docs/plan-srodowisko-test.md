# Środowisko test przed produkcją — plan

Stan: 2026-12-12, **decyzje 1–6 czekają na właściciela** (rekomendacje niżej). Źródło: `dbqm45/pdi`
`docs/plan-budowy-suity.md` §8.1b (dev, test i prod; decyzja właściciela 2026-12-08), kroki (b) i (c). Krok (a) jest
zrobiony: `deploy.yml` z GitHub Environment `prod`, uruchamiany ręcznie, z zatwierdzeniem właściciela (HETZNER.md,
„Wdrożenie z GitHub”).

Właściciel 2026-12-12: test ma pozwalać przed wdrożeniem na produkcję generować dane testowe, sprawdzać wygląd i
puszczać testy; dane testu **czyszczone i zasiewane od nowa przy każdym wdrożeniu**.

## Co jest dziś

- Jedna maszyna (prod). `scripts/deploy.sh` przewija repo do commita z `main`, ustawia `*_TAG` z
  `env.example/root.env`, robi `docker compose pull && up -d` i powtarza `scripts/smoke.sh`, aż przejdzie.
- `scripts/smoke.sh` sprawdza każdą aplikację z zewnątrz (Caddy, TLS, czego nie wolno wystawić);
  `scripts/suite-check.sh <alias>` to, czego z zewnątrz nie widać (połączenia, DI Release → odbiornik pdi).
- Testy wyglądu w Chromium (Playwright i axe-core) mają już di-identity (`browser-test/`), ShipScope i pdi
  (`tests/browser`), ale każda aplikacja sprawdza tylko siebie, na lokalnej kopii w CI, bez prawdziwego logowania i
  bez innych aplikacji.
- Dane przykładowe istnieją tylko w części aplikacji: ShipScope (`FALLBACK`, `npm run dev:mock`), ShipScope Flags
  (`npm run db:seed`), ci_for_sdlc (`docs/TEST-DATA-GENERATOR.md`). di-identity, pdi i di-channels nie mają generatora.

## Jak ma działać

```
merge do main w di-deploy
  └─ zadanie test (GitHub Environment „test”, bez zatwierdzania)
       ├─ deploy.sh na maszynie test: repo, *_TAG, pull, czyszczenie danych, up, zasiew, smoke.sh, suite-check.sh
       └─ testy suity z runnera na adresach *.test: logowanie kontami testowymi, każdy ekran każdej aplikacji
          (wygląd, WCAG 2.2 A/AA, brak przewijania w poziomie, zrzuty jako artefakt), przebieg end-to-end
  └─ zadanie prod (Environment „prod”, czeka na zatwierdzenie właściciela; tylko gdy test przeszedł)
       └─ deploy.sh na prod: te same wersje obrazów, bez czyszczenia i bez zasiewu
```

Obrazy są te same na obu maszynach; różnią się tylko `.env` i `env/` (adresy, sekrety, `SUITE_ENV`).

### Czyszczenie i zasiew (tylko test)

- Maszyna test ma w `.env` `SUITE_ENV=test` i plik `/opt/di-deploy/.test-machine`. `deploy.sh` czyści dane tylko przy
  obu naraz; brak któregokolwiek = zwykłe wdrożenie jak na prod. Żaden skrypt nie ustawia ani `SUITE_ENV`, ani pliku
  (`scripts/lib.sh`: nie zastępujemy ustawionych wartości), więc pomyłka w szablonie nie wyczyści produkcji.
- Czyszczenie: zatrzymanie usług i usunięcie wolumenów danych (`db`, `pdi-registry`, `definition-data`,
  `channels-data`). Wolumen `caddy` zostaje: trzyma certyfikaty Let's Encrypt, a ich wydawanie ma limity.
- Po `up`: `scripts/init.sh` (bazy, role, realm), potem `scripts/seed-test.sh`, który uruchamia generator każdej
  aplikacji w jej własnym obrazie (`docker compose run --rm <usługa> <polecenie seed>`). Generator należy do aplikacji
  (zasada repo: co robi aplikacja, trafia najpierw do jej repozytorium), di-deploy tylko go wywołuje.
- Dane wyłącznie syntetyczne, zawsze te same (stałe ziarno, stałe daty względem dnia wdrożenia), nigdy kopia
  produkcji. Bez kopii zapasowych i bez Storage Box na teście.

### Co zasiewa każda aplikacja (zakres do ustalenia w jej repozytorium)

| Aplikacja | Dane testowe |
|---|---|
| di-identity | organizacja `di-test`, konta testowe z rolami: administrator, editor, viewer w każdej aplikacji; agent z właścicielem (DI4) |
| pdi (DI Decision) | zmiany na różnych etapach (każdy pas), bramki czekające w skrzynce, decyzje w rejestrze, zgłoszenia problemów |
| DI Release (ShipScope) | workspace połączony z `di-test`, wdrożenia i flagi z danych przykładowych (dziś `FALLBACK`) |
| DI Release Control | flagi i usługi z `db:seed` |
| DI Definition | historyjki i ustalenia z generatora (`TEST-DATA-GENERATOR.md`) |
| DI Channels | ustawienia organizacji (godziny ciszy, kanał), bez wysyłania do prawdziwego Slacka poza testowym |

### Testy suity na teście

- W di-deploy `tests/suite/` (osobny `package.json` z Playwright i axe-core, jak `browser-test/` w di-identity; reszta
  repo zostaje bez zależności), zadanie CI w obrazie Playwright.
- Każdy ekran każdej aplikacji po zalogowaniu kontem o danej roli: status, zrzut na komputerze i telefonie, brak błędu
  w konsoli, brak przewijania w poziomie, WCAG 2.2 A/AA. Zrzuty jako artefakt przebiegu; porównanie z poprzednim
  wdrożeniem później.
- Przebieg end-to-end jak próba generalna z README (2026-11-30): tf → pdi (`gate.requested`) → skrzynka → decyzja w
  konsoli → DI Channels; dane z zasiewu.
- Hasła kont testowych w sekretach środowiska `test`, nigdy w repo ani w logu.

## Decyzje do przyjęcia

1. **Maszyna test.** §8.1b mówi „mała, np. CX22” (4 GB). Rekomendacja: **8 GB RAM jak prod**: Keycloak zajmuje 1–2 GB,
   a od 2026-12-08 doszły DI Definition, DI Release Control i konsola pdi; przy 4 GB test mierzyłby brak pamięci, nie
   wydanie.
2. **Logowanie na teście.** Prod loguje osoby przez Google, a automat testowy nie przejdzie logowania Google.
   Rekomendacja: **lokalne konta testowe z hasłem tylko w realmie testu**, tworzone przez generator di-identity i
   włączane zmienną dostępną tylko przy `SUITE_ENV=test`; `configure` odmawia ich, gdy w realmie jest dostawca
   Google produkcji. To wyjątek od zasady di-identity „bez logowania hasłem dla osób”, więc wymaga zgody właściciela i
   zapisu w CLAUDE.md di-identity. Inna droga: konta Google testowe (kruche: Google blokuje logowanie automatów).
3. **Co trafia na test.** Rekomendacja: **każdy merge do `main` di-deploy automatycznie**, a do tego ręcznie gałąź PR-a
   (Run workflow z wybraną gałęzią, tylko na test), żeby sprawdzić zmianę compose albo Caddyfile przed merge'em. Prod
   tylko z `main`.
4. **Prod po teście.** Rekomendacja: **ten sam przebieg workflow**: zadanie prod czeka na zatwierdzenie dopiero po
   zielonym teście, z tym samym commitem. Ręczne uruchomienie samego prod zostaje na awarię (z ostrzeżeniem w logu).
5. **Aplikacje zewnętrzne testu.** Rekomendacja: osobna GitHub App „DI Suite (test)” zainstalowana na repozytorium
   piaskownicy (np. `dbqm45/suite-test-sandbox`), osobna aplikacja Slack w testowym workspace; bez klienta Google
   (decyzja 2), bez Atlassian na start.
6. **Adresy.** Rekomendacja: `*.test.deliveryintelligence.dev` jednym rekordem wildcard A na IP maszyny test, nazwy
   jak na prod (`id.test…`, `decide.test…`).

## Kroki

Każdy krok to osobny PR (di-deploy albo repozytorium aplikacji), po sygnale właściciela.

0. **Ten plan** (`docs/plan-srodowisko-test.md`).
1. **Opis maszyny test w HETZNER.md** (§8.1b krok (b)): maszyna, DNS, aplikacje zewnętrzne testu, Environment `test`,
   `SUITE_ENV` i `.test-machine`. **[serwer]**: właściciel stawia maszynę według opisu.
2. **`deploy.sh` i `deploy.yml`:** czyszczenie i zasiew z dwiema blokadami (test w `tests/` repo: bez `SUITE_ENV=test`
   albo bez pliku nic nie znika), zadanie test po merge'u, prod po zatwierdzeniu (decyzje 3, 4). Do czasu generatorów
   `seed-test.sh` zasiewa tylko to, co już jest (ShipScope Flags, DI Definition).
3. **Generatory w aplikacjach:** di-identity (organizacja i konta, decyzja 2), pdi, potem DI Release, DI Channels;
   każdy z testem, że odmawia działania bez `SUITE_ENV=test`.
4. **Testy suity na teście** (`tests/suite/`): wygląd, WCAG i zrzuty każdej aplikacji, potem przebieg end-to-end.
5. **`docs/plan-budowy-suity.md` §8.1b w pdi:** odnotować stan.

## Ryzyka

- Czyszczenie danych na złej maszynie: dwie blokady i test w repo (krok 2); prod nigdy nie ma pliku `.test-machine`.
- Realm testu z kontami z hasłem: tylko na maszynie test, hasła w sekretach środowiska `test`; maszyna test nie ma
  dostępu do niczego z produkcji (osobne aplikacje zewnętrzne, decyzja 5).
- Zasiew potrafi się rozjechać z aplikacją po zmianie schematu: dlatego generator jest w repozytorium aplikacji i ma
  testy w jej CI.
