# Mängelmelder

Web-App für die Werkstatt (Krane, LKW, PKW): Fahrer und Kranführer melden Mängel per Handy,
die Werkstatt macht daraus Aufträge und arbeitet sie ab. Der Fahrer sieht jederzeit den Stand.

```
Fahrer meldet (Handy, QR-Code am Fahrzeug)
      │
      ▼
Eingang Werkstatt ──► Auftrag erstellen ──► Offen → In Arbeit → (Wartet auf Teile) → Erledigt
      │          └──► an offenen Auftrag anhängen                          │
      └──► Ablehnen (mit Begründung)                     Meldungen „Behoben“, Fahrzeug wieder einsatzbereit
```

**Inhalt**

1. [Funktionen](#funktionen)
2. [Schnellstart (lokal ausprobieren)](#schnellstart-lokal-ausprobieren)
3. [a) Installation mit Docker (Linux-Server)](#a-installation-mit-docker-linux-server)
4. [b) Installation ohne Docker](#b-installation-ohne-docker)
5. [c) HTTPS einrichten](#c-https-einrichten)
6. [d) Erster Login und Admin-Passwort ändern](#d-erster-login-und-admin-passwort-ändern)
7. [e) Benutzer und Fahrzeuge anlegen, QR-Aufkleber drucken](#e-benutzer-und-fahrzeuge-anlegen-qr-aufkleber-drucken)
   - [Fuhrpark aus der Werkstatt-Plattform übernehmen](#fuhrpark-aus-der-werkstatt-plattform-übernehmen)
8. [f) Update auf eine neue Version](#f-update-auf-eine-neue-version)
9. [g) Backup und Wiederherstellung](#g-backup-und-wiederherstellung)
10. [Konfiguration (.env)](#konfiguration-env)
11. [Entwicklung, Tests, Paket bauen](#entwicklung-tests-paket-bauen)
12. [Aufbau und API](#aufbau-und-api)
13. [Sicherheit](#sicherheit)
14. [Entscheidungen](#entscheidungen)
15. [Bekannte Grenzen](#bekannte-grenzen)

---

## Funktionen

**Fahrer-App (Handy)**
- Fahrzeug per QR-Code (normale Handykamera) oder aus der Liste mit Suche wählen; in Chrome/Android zusätzlich „QR-Code scannen“ direkt in der App
- Mehrere betroffene Bereiche, Einsatzbereitschaft (orange/grün; **„Nicht einsatzbereit“ setzt nur die Werkstatt**), Beschreibung, bis zu 8 Fotos/Videos, km-Stand, Betriebsstunden, Standort (Text + optional GPS)
- Fotos werden vor dem Upload im Browser auf ca. 1600 px verkleinert
- „Meine Meldungen“ mit Fortschritt: Gemeldet → Auftrag angelegt → In Arbeit (ggf. wartet auf Teile) → Behoben, oder Abgelehnt mit Begründung
- Als App auf den Startbildschirm installierbar (PWA), Hell-/Dunkelmodus nach Systemeinstellung

**Werkstattmeister / Vertretung und Mechaniker**
- Benutzer mit der Rolle Werkstatt und dem Haken **„Werkstattmeister / Vertretung“** (Verwaltung → Benutzer; mehrere möglich,
  beide gleichzeitig zuständig) sowie Admins bekommen neue Meldungen in den Posteingang und ordnen sie zu. Nur sie dürfen
  Aufträge anlegen, Meldungen anhängen oder ablehnen, die Einsatzbereitschaft ändern und Mechaniker umhängen.
- **🔍 Fehleranalyse** (auf Knopfdruck im Eingang, wird gespeichert): Häufung im selben Bereich (12 Monate), ähnliche frühere
  Reparaturen aus der Historie, passende Hersteller-Fehlercodes mit Messpunkt, weitere offene Mängel am Fahrzeug und wer zuletzt
  in diesem Bereich daran gearbeitet hat – plus KI-Vorschlag, sobald `ANTHROPIC_API_KEY` gesetzt ist.
- **👷 Mechaniker zuordnen …** legt den Auftrag an; der Mechaniker bekommt eine Nachricht (Posteingang, Telegram).
- Rolle **Mechaniker**: sieht unter „Meine Aufträge“ nur die eigenen Aufträge samt Fehleranalyse, setzt den Status, bucht
  Zeiten (für sich) und Material, schreibt den Abschlussbericht; liest die Fahrzeugakte; kann selbst Mängel melden.
- Werkstatt-Benutzer ohne Haken sehen Eingang, Board und Akten, ordnen aber nicht zu.

**Werkstatt (PC/Tablet)**
- Kennzahlen: neue Meldungen, Fahrzeuge nicht einsatzbereit, Aufträge in Arbeit, warten auf Teile
- Eingang (dringendste zuerst): Einsatzbereitschaft festlegen (auch „Nicht einsatzbereit“), Auftrag erstellen, an offenen Auftrag desselben Fahrzeugs anhängen, ablehnen
- Auftragsboard mit 4 Spalten (Erledigt: letzte 30 Tage), Archiv mit Suche, Fahrzeugtabelle mit berechnetem Status
- Auftragsdetail als Seitenleiste (Handy: Vollbild): Mechaniker, Status, Arbeitszeiten, Material, Abschlussbericht, Verlauf, Fotos groß ansehen
- Automatische Aktualisierung alle 20 Sekunden; bei neuer „Nicht einsatzbereit“-Meldung rotes Banner und optional Ton
- Druckansicht je Auftrag

**Fahrzeugakte (Werkstatt)** – seit der Übernahme der Werkstatt-Plattform wird sie hier gepflegt
- Reparaturhistorie, Datenblätter und Dokumente (PDF) anlegen, ändern, löschen
- Ein abgeschlossener Auftrag wird automatisch Eintrag der Reparaturhistorie (Mängel, Abschlussbericht, Teile, Stunden)
- Fehlercodes, Schaltpläne, Bauteile, Handbücher (nur lesend, Herstellerdaten)
- **KI-Reparaturvorschlag** im Auftrag (optional, mit Anthropic-API-Schlüssel)
- **🔧 Fehlercode-Hilfe** im Auftrag und in der Fahrzeugakte: Herstellertext zerlegt, Fehlerart, Prüfschritte zum Abhaken,
  Messpunkt, Schaltplan, Handbuchseiten und die Erfahrung der eigenen Werkstatt (ohne KI)

**Prüffristen** (Menü „Prüffristen“ und Reiter in der Fahrzeugakte)
- Je Fahrzeug UVV (Sachkundiger), Sachverständigenprüfung, HU, SP, Tachograph, Ladekran, Anschlagmittel, Feuerlöscher,
  Wartung nach Betriebsstunden oder eigene Prüfungen. Die Vorlagen bringen Start-Intervalle mit, die je Fahrzeug anpassbar
  sind (maßgeblich ist das Prüfbuch). Fällig nach Datum und/oder Betriebsstunden.
- Nächste Fälligkeit direkt eintragen (Plakette, Prüfbuch) oder aus letzter Prüfung + Intervall berechnen lassen.
- Ampel: **überfällig**, **bald fällig** (30 Tage bzw. 50 Bh vorher), in Ordnung. Zähler im Menü, Hinweis in der Übersicht der Fahrzeugakte.
- **✔ Erledigt …** speichert den Nachweis (Datum, Betriebsstunden, Ergebnis, Bemerkung) und setzt die nächste Fälligkeit
  aus dem Intervall. Prüfberichte als PDF unter Dokumente (Art „Prüfbericht“).
- Betriebsstundenstand = höchster bekannter Stand aus Meldungen, Reparaturhistorie und Prüfnachweisen.
- Erinnerung (stündlich geprüft, je Stufe einmal, gesammelt) per Posteingang und Telegram an Werkstattmeister/Vertretung
  und Admins; bei „überfällig“ auch an die Dispo.
- Anlegen, ändern und erledigen darf die Werkstatt. Dispo und Mechaniker lesen nur, Fahrer sehen die Fristen nicht.

**Dispo**
- Werkstatt erstellt aus der Akte den **Mängelbericht auf der Firmenvorlage** (PDF, vorausgefüllt aus den offenen Meldungen, Fotos als Zusatzseiten) und übergibt ihn mit geschätzter Dauer
- Rolle **Dispo** sieht nur Mängelberichte und Kalender und schlägt Reparaturtermine vor; die Werkstatt bestätigt oder lehnt ab
- Ein bestätigter Termin wird **voraussichtlicher Reparaturtermin** der Aufträge – den sehen die Fahrer beim Scan
- Monatskalender (Vorschläge gestrichelt, bestätigte fest): je Zeile Fahrzeug-ID, Bezeichnung und Thema (betroffene Bereiche);
  beim Überfahren mit der Maus eine große Zusammenfassung (Zeitraum, Dauer, Zustand, Mängelbericht-/Auftrags-/Meldungsnummern,
  Hinweise, Mängelliste); darunter eine Terminliste des Monats (auch fürs Handy). Zähler im Menü

**Posteingang (✉️ oben rechts, alle Rollen)** mit Zahl der ungelesenen Nachrichten (alle 60 s aktualisiert, Hinweis bei neuer Nachricht):
- Werkstatt/Admin: neue Meldung, neuer Auftrag, **Auftrag zugewiesen**, Meldung an eigenen Auftrag angehängt, Terminvorschlag der Dispo
- Dispo: neuer Mängelbericht, Termin bestätigt/abgelehnt
- Fahrer: Meldung abgelehnt (mit Begründung), Mangel behoben
- Klick öffnet die passende Seite (z. B. den Auftrag); wer die Aktion selbst ausgelöst hat, bekommt keine Nachricht.
  Gelesene Nachrichten werden nach 90 Tagen gelöscht.

**Benachrichtigung per Telegram** (optional): Werkstatt bei neuer Meldung und Terminvorschlag, Mechaniker bei Zuweisung,
Dispo bei neuem Bericht und Entscheidung, Fahrer bei abgelehnter Meldung

**Admin**
- Benutzer anlegen, deaktivieren, Rolle ändern, Passwort zurücksetzen, E-Mail und Telegram-Chat hinterlegen
- Fahrzeuge anlegen, bearbeiten, deaktivieren; QR-Aufkleber für A4 drucken

---

## Schnellstart (lokal ausprobieren)

Voraussetzung: Node.js 22 LTS.

```bash
npm install
npm run seed     # optional: Beispiel-Fahrzeuge und Testbenutzer (Passwörter werden angezeigt)
npm start        # http://localhost:3000
```

Beim ersten Start wird das Konto `admin` angelegt; das Passwort steht im Konsolen-Log
(oder kommt aus `ADMIN_PASSWORD`).

---

## a) Installation mit Docker (Linux-Server)

Voraussetzung: Docker Engine mit Compose-Plugin (`docker compose version` ≥ 2.24).

```bash
# 1. Paket auf den Server kopieren und entpacken
sudo mkdir -p /opt/maengelmelder && cd /opt/maengelmelder
sudo unzip ~/maengelmelder-1.0.0.zip && sudo mv maengelmelder-1.0.0/* maengelmelder-1.0.0/.[!.]* . && sudo rmdir maengelmelder-1.0.0

# 2. Konfiguration anlegen
sudo cp .env.example .env
sudo nano .env            # mindestens BASE_URL setzen, optional ADMIN_PASSWORD

# 3. Bauen und starten
sudo docker compose up -d --build

# 4. Prüfen
sudo docker compose ps                     # Status „healthy“
curl http://localhost:3000/api/health      # {"status":"ok",...}
sudo docker compose logs app | grep -A3 "Admin-Konto"   # erstes Admin-Passwort
```

Die Daten (Datenbank und Fotos) liegen im Docker-Volume `maengelmelder-data` und bleiben bei
Updates und Neustarts erhalten. Der Container läuft als Benutzer `node` (nicht root) und
startet nach einem Server-Neustart automatisch (`restart: unless-stopped`).

Für HTTPS siehe [Abschnitt c](#c-https-einrichten). Für Handys ist HTTPS Pflicht.

---

## b) Installation ohne Docker

### Linux (Node 22 direkt)

```bash
# Node.js 22 LTS installieren (z. B. über NodeSource oder die Paketquellen der Distribution)
node -v    # muss v22.x zeigen

# Eigener Systembenutzer und Programmordner
sudo useradd --system --home /opt/maengelmelder --shell /usr/sbin/nologin maengelmelder
sudo mkdir -p /opt/maengelmelder && cd /opt/maengelmelder
sudo unzip ~/maengelmelder-1.0.0.zip && sudo mv maengelmelder-1.0.0/* maengelmelder-1.0.0/.[!.]* . && sudo rmdir maengelmelder-1.0.0
sudo npm ci --omit=dev
sudo cp .env.example .env && sudo nano .env
sudo mkdir -p data && sudo chown -R maengelmelder:maengelmelder data
sudo chmod 640 .env && sudo chown root:maengelmelder .env
```

`better-sqlite3` bringt für gängige Systeme fertige Binärdateien mit. Falls `npm ci` dennoch
kompilieren muss: `sudo apt install python3 make g++`.

**Variante 1: systemd-Dienst (empfohlen)**

```bash
sudo cp deploy/maengelmelder.service /etc/systemd/system/
# Pfade/Benutzer in der Datei prüfen; ggf. ExecStart auf den Pfad von `which node` anpassen
sudo systemctl daemon-reload
sudo systemctl enable --now maengelmelder
sudo journalctl -u maengelmelder -f     # Log, enthält beim ersten Start das Admin-Passwort
```

**Variante 2: pm2**

```bash
sudo npm install -g pm2
sudo -u maengelmelder pm2 start deploy/ecosystem.config.cjs
sudo -u maengelmelder pm2 save
sudo pm2 startup systemd -u maengelmelder --hp /opt/maengelmelder
```

Wichtig: Immer nur **eine** Instanz starten (SQLite, kein Cluster-Modus).

### Windows Server

1. **Node.js 22 LTS** (x64, MSI) von nodejs.org installieren.
2. ZIP nach `C:\Maengelmelder` entpacken (Inhalt des Ordners `maengelmelder-1.0.0` direkt dorthin).
3. PowerShell **als Administrator**:
   ```powershell
   cd C:\Maengelmelder
   npm ci --omit=dev
   copy .env.example .env
   notepad .env          # BASE_URL usw. setzen
   npm start             # Test: http://localhost:3000, mit Strg+C beenden
   ```
4. **Als Windows-Dienst** betreiben, z. B. mit [NSSM](https://nssm.cc):
   ```powershell
   nssm install Maengelmelder "C:\Program Files\nodejs\node.exe" "server\index.js"
   nssm set Maengelmelder AppDirectory C:\Maengelmelder
   nssm set Maengelmelder AppStdout C:\Maengelmelder\data\service.log
   nssm set Maengelmelder AppStderr C:\Maengelmelder\data\service.log
   nssm set Maengelmelder Start SERVICE_AUTO_START
   nssm start Maengelmelder
   ```
5. Windows-Firewall: Port 3000 nur freigeben, wenn kein Reverse-Proxy davor läuft (siehe c).

---

## c) HTTPS einrichten

> **Ohne HTTPS funktionieren auf dem Handy weder „Zum Startbildschirm hinzufügen“ (PWA) noch
> der Kamera-Scan in der App noch die Standortbestimmung.** Browser erlauben diese Funktionen
> nur auf sicheren Seiten. Für den Echtbetrieb also immer HTTPS einrichten.

Voraussetzung: eine (Sub-)Domain, z. B. `maengel.firma.de`, deren DNS-Eintrag (A/AAAA) auf den
Server zeigt, und freie Ports 80/443.

Danach in `.env`: `BASE_URL=https://maengel.firma.de` (die QR-Codes enthalten diese Adresse,
das Session-Cookie wird dann automatisch als `Secure` gesetzt).

### Mit Docker + Caddy (automatisches Let's-Encrypt-Zertifikat)

1. In `Caddyfile` die Domain eintragen.
2. In `docker-compose.yml` den `caddy`-Block und die Volumes `caddy-data`/`caddy-config` einkommentieren
   und beim Dienst `app` die `ports`-Zeilen auskommentieren.
3. `sudo docker compose up -d` – Caddy holt das Zertifikat selbst und erneuert es automatisch.

### Mit vorhandenem nginx

Beispielkonfiguration: `deploy/nginx-maengelmelder.conf` (Uploads bis 450 MB, lange Timeouts).
Zertifikat z. B. mit `sudo certbot --nginx -d maengel.firma.de`. In `.env` dann `HOST=127.0.0.1`
(App nur lokal erreichbar).

### Windows Server

Am einfachsten [Caddy für Windows](https://caddyserver.com/download) als Dienst mit einer
Caddyfile wie oben, aber `reverse_proxy localhost:3000`. Alternativ IIS mit „Application Request
Routing“ + „URL Rewrite“ als Reverse-Proxy und einem Zertifikat (z. B. über win-acme).

---

## d) Erster Login und Admin-Passwort ändern

1. Beim allerersten Start (leere Datenbank) wird das Konto **`admin`** angelegt:
   - Ist `ADMIN_PASSWORD` gesetzt, gilt dieses Passwort.
   - Sonst steht ein zufälliges Passwort **einmalig** im Log
     (`docker compose logs app` bzw. `journalctl -u maengelmelder`).
2. `BASE_URL` im Browser öffnen, mit `admin` anmelden.
3. Die App verlangt sofort ein neues Passwort (mind. 8 Zeichen). Erst danach geht es weiter.
4. `ADMIN_PASSWORD` danach aus der `.env` entfernen. Es wird ohnehin nur beim ersten Start verwendet.

Passwort vergessen? Ein anderer Admin kann es unter **Verwaltung → Benutzer → Passwort**
zurücksetzen.

---

## e) Benutzer und Fahrzeuge anlegen, QR-Aufkleber drucken

**Benutzer** (Verwaltung → Benutzer → „Neuer Benutzer“)
- Rollen: **Fahrer** (melden, eigene Meldungen), **Werkstatt** (Meldungen und Aufträge, darf
  auch melden), **Admin** (zusätzlich Verwaltung).
- Mechaniker sind Benutzer mit der Rolle Werkstatt (oder Admin).
- Es wird ein Start-Passwort vorgeschlagen; standardmäßig muss es bei der ersten Anmeldung
  geändert werden.
- Fahrer bleiben auf dem Handy angemeldet (`SESSION_DAYS`, Standard 90 Tage, verlängert sich
  bei Nutzung).
- Deaktivieren meldet die Person sofort ab; ihre Meldungen bleiben erhalten.

**Fahrzeuge** (Verwaltung → Fahrzeuge → „Neues Fahrzeug“; Werkstattleiter sehen in der Verwaltung nur diesen Reiter)
- Interne Nr. (z. B. `K-07`, `L-11`, `P-02`), Bezeichnung, Kennzeichen, Typ (Kran/LKW/PKW).
- Nicht mehr genutzte Fahrzeuge deaktivieren statt löschen (Historie bleibt).

### Neue Fahrzeuge einlesen

Wer ein Fahrzeug anlegt (Recht „Neue Fahrzeuge anlegen“, Voreinstellung Werkstattleiter und Admin),
bekommt eine **Checkliste der Unterlagen** (`#/einlesen/<id>`; offene Checklisten und der Stand je Fahrzeug stehen unter Verwaltung → Fahrzeuge):

| Typ | Pflicht | Optional |
|---|---|---|
| Kran | Schaltplan Elektrik, BMK-Liste Ober- und Unterwagen, Original-Fehlercodeliste, Betriebsanleitung, Wartungsanleitung, Hydraulikplan, Pneumatikplan, Fahrzeugschein | BMK-Liste Motor, Betriebsstoffe, Diagnosehandbuch |
| LKW | Fahrzeugschein | Betriebsanleitung, Wartungsanleitung, Schaltplan |
| PKW, Anhänger | Fahrzeugschein | Betriebsanleitung |

(Katalog: `ONBOARDING_DOCS` in `public/js/constants.js`.) Jede Pflicht-Unterlage wird hochgeladen
oder begründet als „gibt es nicht“ markiert. Ist das Modell schon im System (z. B. zweiter
LTM 1090-4.2), lässt sich die vorhandene Fassung übernehmen, wenn sie zur Seriennummer passt –
sonst wird eine **fahrzeugeigene Fassung** (`schaltplan-1071`) eingelesen, die nur dieses Fahrzeug
nutzt. Fehlt etwas, kommt jeden Morgen ab 7 Uhr eine Erinnerung (Posteingang und Telegram).

Die Aufbereitung läuft im Hintergrund, eine Datei nach der anderen, und übersteht Neustarts:
- alle PDFs: Seitentext für Volltextsuche und Anzeige (`kb_pages`); eingescannte PDFs per
  Texterkennung (Tesseract, deutsch);
- Schaltplan (Liebherr-E-Plan): Blattkennung je Seite aus dem Plankopf („O-52“, „U-12“; Zeichnung
  `…-920.…` = Unterwagen), Kennzeichen, Pins, Leitungen, Sicherungen (`scripts/schaltplan-index.py`);
- BMK-Liste: Bauteile mit Bereich, Gruppe, Beschreibung und LSB-Adresse (`scripts/bmk-index.py`);
- LICCON-Fehlercodeliste: Code, Kurztext, Reaktion, Behebung, Stecker, Blatt, LSB-Teilnehmer
  (`scripts/fehlercodeliste-index.py`);
- Fahrzeugschein: als Dokument in die Fahrzeugakte (Fotos werden zu PDF).

Eingelesene Fehlercodes und Bauteile tragen ihre Herkunft in `source`; erneutes Hochladen ersetzt
nur diese Einträge. Das Modell eines Fahrzeugs steht in `vehicles.kb_model` (Vorschlag aus der
Bezeichnung, z. B. „Liebherr LTM 1070-4.2“ → `LTM1070-4.2`, änderbar bis zum ersten Einlesen).

Werkzeuge: `poppler-utils`, `tesseract-ocr` + `tesseract-ocr-deu` (Systempakete) und PyMuPDF.
PyMuPDF richtet `npm run werkzeuge` ohne Root-Rechte in `.venv` im Projektordner ein
(oder `PYTHON_BIN` auf ein Python mit PyMuPDF setzen). Die Leser sind an den vorhandenen
Liebherr-Unterlagen geprüft (alle Blattkennungen, Fehlercodes und Messpunkte stimmen mit dem
Bestand überein).

**QR-Aufkleber** (Verwaltung → Fahrzeuge → „QR-Aufkleber drucken“)
- A4-Raster 3 × 5 (ca. 63 × 55 mm), filterbar nach Typ, mehrere Stück je Fahrzeug möglich.
- Im Druckdialog Skalierung 100 % wählen. Für den Außeneinsatz wetterfeste Etiketten oder
  Laminat verwenden.
- Der QR-Code enthält `BASE_URL/?v=<Fahrzeugnr>`. **Erst drucken, wenn `BASE_URL` endgültig ist.**
  Wer den Code mit der Handykamera scannt, landet direkt im Meldeformular mit diesem Fahrzeug
  (vorher ggf. Login).

### Fuhrpark aus der Werkstatt-Plattform übernehmen

Die Fahrzeug-Stammdaten der Werkstatt-Plattform (`/opt/werkstatt`, PostgreSQL) lassen sich
übernehmen und später erneut abgleichen. Die Plattform-ID (z. B. `FZ-0042`) wird zur
Fahrzeugnummer. Übernommen werden Bezeichnung (Hersteller + Typ), Kennzeichen,
Fahrgestellnummer, Baujahr, Standort und Notizen.

**1. Export aus der Plattform** (auf deren Server, mit root- bzw. Docker-Rechten):

```bash
cd /opt/werkstatt
sudo docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\copy (SELECT v.id, v.type AS typ, v.manufacturer AS hersteller, v.license_plate AS kennzeichen, v.vin AS fahrgestellnummer, v.year_built AS baujahr, l.name AS standort, v.notes AS notizen FROM vehicles v JOIN locations l ON l.id = v.location_id ORDER BY v.id) TO STDOUT WITH (FORMAT csv, HEADER)"' > fuhrpark.csv
head -3 fuhrpark.csv      # Kontrolle: Kopfzeile id,typ,hersteller,…
```

Die Spalten entsprechen der Excel-Vorlage `vorlagen/fahrzeuge.xlsx` der Plattform. Eine dort
gepflegte Excel-Liste kann man deshalb auch als „CSV UTF-8“ speichern und direkt verwenden
(Komma oder Semikolon als Trenner).

**2. Import in den Mängelmelder**, wahlweise:

- **Oberfläche:** Verwaltung → Fahrzeuge → „Fuhrpark importieren (CSV)“. Zuerst kommt eine
  Vorschau, erst danach wird gespeichert.
- **Kommandozeile:**
  ```bash
  npm run import:fuhrpark -- fuhrpark.csv --pruefen        # Vorschau, speichert nichts
  npm run import:fuhrpark -- fuhrpark.csv                  # übernehmen
  # Docker:
  docker compose cp fuhrpark.csv app:/tmp/fuhrpark.csv
  docker compose exec app npm run import:fuhrpark -- /tmp/fuhrpark.csv --pruefen
  ```
  Optionen: `--standard-typ kran|lkw|pkw` (für nicht erkennbare Fahrzeuge),
  `--fehlende-deaktivieren` (Fahrzeuge, die nicht mehr in der Liste stehen, deaktivieren).

**Regeln**
- **Kategorie (Kran/LKW/PKW):** Die Plattform führt nur Modellnamen. Die Kategorie wird deshalb
  aus Modell, Hersteller und Notizen abgeleitet (z. B. „LTM“, „Mobilkran“ → Kran; „Actros“,
  „Kipper“ → LKW; „Sprinter“, „Werkstattwagen“ → PKW). Was nicht erkennbar ist (z. B.
  Gabelstapler), wird als Fehler gemeldet, außer man wählt eine Standard-Kategorie oder ergänzt
  die Spalte `kategorie`. Erkannte Kategorien bitte in der Vorschau prüfen.
- **Erneuter Import:** Fahrzeuge mit gleicher Nummer werden aktualisiert. Die Kategorie ändert
  sich dabei nur über die Spalte `kategorie`, nie durch die automatische Erkennung. Von Hand
  korrigierte Kategorien bleiben also erhalten. Fehlt eine Spalte in der Datei, bleibt das Feld
  unverändert.
- **Fehlerhafte Zeilen** werden übersprungen und mit Zeilennummer gemeldet. Enthält die Datei
  Fehler, wird „fehlende deaktivieren“ nicht ausgeführt (Schutz vor versehentlichem Abschalten).
- **QR-Aufkleber der Plattform** (Inhalt `FZ-0042|Typ|Kennzeichen`) erkennt der Scanner in der
  App. Die normale Handykamera kann damit aber nicht die App öffnen, weil der Code keine
  Internetadresse enthält. Dafür neue Aufkleber über „QR-Aufkleber drucken“ erzeugen.

### Hochzeit: Übernahme der Werkstatt-Plattform

Der Mängelmelder ist die **Hauptplattform**. Die ältere Werkstatt-Plattform (`/opt/werkstatt`,
Python/PostgreSQL, bisher unter kran-support.de) wird abgelöst: Ihre Daten werden in den
Mängelmelder übernommen und hier weitergepflegt. Quelle ist ihre tägliche Datenbanksicherung
(`/var/backups/werkstatt/db-*.sql.gz`) und der Spiegel ihrer Dateien (`/var/backups/werkstatt/uploads/uploads`).
Die Plattform selbst wird dabei nur gelesen.

```bash
npm run uebernahme -- --frisch        # vorher neue Sicherung erzeugen (sudo werkstatt-ctl backup)
npm run uebernahme                    # neueste vorhandene Sicherung
npm run uebernahme -- --ohne-dateien  # ohne PDFs zu kopieren
```

| Daten der Plattform | im Mängelmelder |
|---|---|
| Fahrzeuge (Nummer = Plattform-ID, Kategorie, Hersteller, Kennzeichen, FIN, Baujahr, Standort, Notizen) | Fahrzeuge |
| Reparaturhistorie, archivierte Mängellisten | Fahrzeugakte → Aufträge & Historie (**bearbeitbar**) |
| Wartungsdatenblätter | Fahrzeugakte → Datenblatt (**bearbeitbar**) |
| Einsatzberichte (PDF) | Fahrzeugakte → Dokumente (**bearbeitbar**, Upload) |
| Fehlercodes, Bauteile, Störmeldungen, Handbuch- und Schaltplanseiten | Fahrzeugakte → Fehlercodes, Schaltplan, Bauteile, Handbücher |
| Benutzer (Werkstattleiter, Dispo) | Benutzer – **Passwort bleibt gültig**, Benutzername = Teil der E-Mail vor dem @ (z. B. `g.machuletz`), Telegram-Chat wird übernommen |
| Mängelmeldungen mit Fotos | Meldungen (Kategorie → Bereich, Name des Meldenden im Text) |
| Werkstattaufträge mit Zeiten, Material, Verlauf | Aufträge (neue WA-Nummer, alte Nummer im Verlauf) |
| Dispo-Berichte und Termine | Dispo |
| Handbuch-/Schaltplan-PDFs, Fahrzeugdokumente (ca. 1 GB) | Kopie unter `data/archiv/` |

**Mehrfach ausführbar:** Ein weiterer Lauf holt nur, was in der Plattform neu dazugekommen ist
(z. B. während der Umstellung), und überschreibt nichts, was im Mängelmelder geändert wurde.
Nur die Herstellerdaten (Fehlercodes, Handbuchseiten …) werden jedes Mal komplett ersetzt – sie
sind nicht bearbeitbar. Nach der ersten Übernahme verweigert der frühere `npm run sync:plattform`
den Dienst, weil er die Historie ersetzen würde.

**Umstellung von kran-support.de auf den Mängelmelder** (einmalig):
1. `npm run uebernahme -- --frisch` – holt den letzten Stand.
2. Root stellt nginx für kran-support.de auf den Mängelmelder um (Vorlage
   `deploy/nginx-kran-support.conf.example`: `proxy_pass http://127.0.0.1:3080`,
   `client_max_body_size 400m`, `X-Forwarded-Proto`).
3. In `.env`: `BASE_URL=https://kran-support.de` (Cookie wird damit `Secure`; QR-Codes zeigen auf
   die Domain), optional `HOST=127.0.0.1`, `TELEGRAM_BOT_TOKEN` von der Plattform übernehmen.
   Server neu starten.
4. Ab jetzt https://kran-support.de verwenden (auch in BlueStacks). Mit HTTPS funktioniert der
   Live-Kamera-Scan. Die alten Aufkleber (`ID|Typ|Kennzeichen`) liest der Scanner weiterhin.
5. Zur Sicherheit noch einmal `npm run uebernahme` (falls jemand kurz vorher noch etwas in der
   Plattform erfasst hat). Danach kann Root die Plattform stoppen.

Die Schnittstelle der Plattform für Fremd-Apps (`POST /api/v1/maengel` mit API-Schlüssel) ist
nicht übernommen; laut Protokoll wurde sie nicht genutzt.

Herstellerdaten werden einem Fahrzeug über das Modell zugeordnet (z. B. „Liebherr LTM 1090-4.2“
→ `LTM1090-4.2`); ein Dokument wie `schaltplan-1003` gilt nur für Fahrzeug 1003 und ersetzt dort
den allgemeinen Plan. Seitenbilder erzeugt `pdftoppm` (Paket `poppler-utils`) beim ersten Abruf
und legt sie unter `data/cache/seiten/` ab.

### Mängelbericht und Termine mit der Dispo

1. **Werkstatt:** Fahrzeugakte → **„📝 Mängelbericht Dispo“**. Das Formular ist aus allen offenen
   Meldungen vorausgefüllt (Datum, Namen, Typ, Kennzeichen, ID, km-Stand, Mängelliste); KM, Betriebsstunden,
   HU, SP, UVV und Anschlagmittel werden ergänzt, Fotos (JPEG/PNG) können als Zusatzseiten gewählt werden.
   - **„Nur PDF herunterladen“** erzeugt den Bericht auf der Firmenvorlage (`server/assets/maengelbericht_vorlage.pdf`);
     Seite 1 bleibt im PDF-Programm bearbeitbar, lange Listen laufen auf Folgeseiten weiter.
   - **„An Dispo übergeben“** mit geschätzter Dauer (Tage/Stunden) speichert eine Kopie für die Dispo.
2. **Dispo** (Rolle „Dispo“) sieht unter „Dispo“ die Berichte und schlägt Termine vor (Beginn, optional
   Ende und Uhrzeit; ohne Ende gilt die geschätzte Dauer).
3. **Werkstatt** bestätigt oder lehnt ab. Mit der Bestätigung wird der Beginn bei allen offenen Aufträgen
   zu den Meldungen des Berichts als **voraussichtlicher Termin** eingetragen – auch bei Aufträgen, die erst
   später aus diesen Meldungen entstehen. Die Fahrer sehen ihn beim Scan.
4. Der **Kalender** zeigt alle Termine; die Zahl am Menüpunkt „Dispo“ zeigt der Dispo die Berichte ohne
   Vorschlag und der Werkstatt die Vorschläge ohne Entscheidung.

### Telegram und KI-Vorschlag

- **Telegram:** `TELEGRAM_BOT_TOKEN` in `.env` (z. B. den Bot der Plattform). Die Person schreibt dem Bot
  „/start“; dann in Verwaltung → Benutzer → Bearbeiten → „Chats abrufen“ den Chat auswählen und mit „Test“
  prüfen. Werkstatt und Admins bekommen neue Meldungen und Terminvorschläge, die Dispo neue Berichte und
  Entscheidungen – ohne Namen der Meldenden und ohne Fotos.
- **KI-Reparaturvorschlag:** `ANTHROPIC_API_KEY` in `.env` setzt den Knopf „💡 Vorschlag anfordern“ in jeden
  Auftrag. Übertragen werden Fahrzeugtyp, Baujahr, die Mängel (Bereiche, Beschreibung, km/Bh), die letzten
  15 Einträge der Reparaturhistorie und passende Fehlercodes mit Messpunkt – **keine Namen**, Freitexte aber
  unverändert. Die Antwort (Ursachen mit Wahrscheinlichkeit, Prüfschritte, Teile, Sicherheitshinweise) ist
  als Vorschlag gekennzeichnet und wird nicht gespeichert. Modell: `AI_MODEL` (Standard `claude-opus-5-5`).

### Fehlercode-Hilfe

Steht in einer Meldung ein Hersteller-Fehlercode (6 Zeichen, z. B. `8B5600`), zeigt der Auftrag den Abschnitt
**„🔧 Fehlercode-Hilfe“** – auch für Mechaniker. Dieselbe Karte erscheint in der Fahrzeugakte unter „Fehlercodes“.

- **Herstellertext zerlegt** (`server/repair-help.js`): Auswirkung, Abhilfe als einzelne Schritte, Servicenummer,
  Steuergerät bzw. Messpunkt, Klasse (E = Fehler, B = Bedienmeldung), bei Motor/Getriebe SPN/FMI nach SAE J1939.
  Die Auswirkung wird grob eingestuft („Funktion eingeschränkt“ / „Nur Fehlerspeicher“).
- **Fehlerart und Prüfablauf:** Kurzschluss nach Masse/Plus, Leitung unterbrochen, CAN-Bus, LSB-Teilnehmer,
  Software, Versorgung, Ausgang/Strom, Temperatur, Druck, AdBlue/SCR, Kalibrierung, Signal, Steuergerät intern,
  Bedienmeldung. Zu jeder Art gibt es einen festen Ablauf aus allgemeiner Werkstattpraxis (z. B. CAN: 60 Ω
  zwischen High und Low). Die Herstellerschritte stehen immer zuerst und sind markiert.
- **Abhaken:** Die Haken bleiben auf dem Gerät gespeichert; „Abgehakte Schritte in den Abschlussbericht
  übernehmen“ schreibt sie als Liste in den Bericht.
- **Erfahrung:** Beim Abschluss fragt der Auftrag je Code (freiwillig) „Ursache war“, „Getauschtes Teil“ und
  „Fehler danach weg?“. Beim nächsten Auftrag mit demselben Code und Kranmodell steht oben auf der Karte z. B.
  „Stecker am Geber korrodiert – 3×, 3× danach behoben“. Dazu Einträge der Reparaturhistorie, die den Code nennen.
- **Handbuchseiten:** Stichwortsuche im Diagnosehandbuch des Modells. Schulungsunterlagen stehen nicht auf der Karte.
- **Rubrik „Schulung“** (Werkstatt → Reiter „Schulung“; Mechaniker haben dafür einen eigenen Navigationspunkt):
  Schulungsunterlagen der Hersteller (LICCON-Test-/Einstellprogramme, Lenkung, SCR, Wegfahrsperre, Allison …) nach
  Hersteller gegliedert, mit Volltextsuche (`GET /api/kb/training`, `/api/kb/training/search`). Sie gelten für alle
  Fahrzeuge und stehen deshalb nicht in den Handbüchern jedes Fahrzeugs.
- **Original-Fehlercodeliste:** Der Reiter „Fehlercodes“ der Fahrzeugakte zeigt die Original-LEC des Herstellers
  (Dokument `fehlercodeliste`, fahrzeugeigen `fehlercodeliste-<Nr>`); jede Karte hat „📄 Originalliste S. …“ mit der Seite,
  auf der der Code steht. Übernahme eines PDF: `npm run handbuch:import -- <Modell> <Dokument> "<Titel>" <datei.pdf>`.
- **LSB-Teilnehmer aus der BMK-Liste:** Meldet ein Steuergerät einen Busteilnehmer („LSBC Teilnehmer Adr. 30“),
  sucht die Karte in der BMK-Liste des Modells das Bauteil mit dieser Adresse (Buchstabe → Busnummer: LSBA = LSB1,
  LSBB = LSB2 …) und zeigt es als betroffenes Bauteil, z. B. „N901 Längengeber Telezylinder“. Stecker/Pin im
  Fehlertext (z. B. `A361.X4:11`) sind dann nur der Busanschluss am meldenden Steuergerät.
- **Schaltplan (Leitungsverfolgung):** Nennt der Fehlertext einen Pin mit Blatt (z. B. `A44.X3:6 U-106.F2`), verfolgt
  die Karte die Leitung im Schaltplan des Modells: Signal am Pin mit Klartext („A44.E0.1 – Winkelgeber Kanal B
  Vorderachse“), Zwischenstecker mit Pin (auch über mehrere Blätter, nur im selben Wagen), Kabel und das Bauteil am
  Leitungsende mit Namen aus der BMK-Liste. Mehrere Kandidaten werden nach Übereinstimmung mit dem Signaltext geordnet.
  Daraus entstehen konkrete Prüfschritte (markiert „Schaltplan“): Leitung durchmessen `A44.X3 Pin 6 → X233 Pin 5 → B50`,
  Zwischenstecker öffnen, Bauteil prüfen. Busleitungen (LSB/CAN) werden nicht verfolgt – dort gilt der LSB-Teilnehmer.
  Der Knopf „Schaltplan“ öffnet im fahrzeugeigenen Plan die Seite, auf der der Pin wirklich steht (Blattnummern weichen
  dort teils ab). Laufen mehrere Codes eines Auftrags über denselben Stecker oder dasselbe Bauteil, steht das auf der Karte.

  Der Index entsteht einmalig aus den Schaltplan-PDFs (`scripts/schaltplan-index.py`, braucht PyMuPDF; die E3-Pläne haben
  eine verschobene Zeichenkodierung, die das Skript zurückrechnet, A3-Ausgaben werden auf A4 umgerechnet) und wird mit `npm run schaltplan:import -- index.json`
  übernommen (Tabellen `kb_schematic_pins`, `kb_schematic_wires`, `kb_schematic_tags`). Die PDFs selbst kommen nicht ins Git.
- **Fahrzeugeigene Fehlercodeliste:** Codes mit der Herkunft `fehlercodeliste-<Fahrzeugnr>` gelten nur für dieses Fahrzeug
  und ersetzen dort die Liste des Modells (`errorScope` in `server/legacy.js`); Leitungsweg, Blatt und Sicherung kommen dann
  aus `schaltplan-<Fahrzeugnr>`. So eingelesen für #1053, #1052 und #1003 (dort fehlt im Plan die Sicherungstabelle des Oberwagens, sie kommt mit Hinweis aus dem Modell-Plan):
  `handbuch:import -- LTM1250-5.1 schaltplan-1053 "Schaltplan Elektrik (#1053)" spl.pdf --blaetter index.json`,
  `schaltplan:import -- index.json`, `fehlercodes:import -- liste.json` (aus `scripts/fehlercodeliste-index.py`).
- **Hilfe nach Symptom** (`server/symptoms.js`): Wörter der Meldung → Signale im Schaltplan (Bauteil, Anschluss, Sicherung, Codes),
  Bauteile der BMK-Liste, Grove-Meldungen und ähnliche Reparaturen (Historie, Einsatzberichte, erfasste Ursachen).
  In der Fahrzeugakte über die Suche im Reiter „Fehlercodes“.
- **Geführte Fehlersuche, Bestätigen, Ersatzteile** (`server/help-extras.js`, `public/js/repair-tools.js`): Ergebnisse der Schritte je
  Auftrag (`order_checks`), „stimmt / stimmt nicht“ je Anschluss (`kb_confirmations`), Artikelnummer je Fahrzeug und
  Kennzeichen (`part_links`, Suche in den Dokumenten `ersatzteilkatalog-<Nr>`). Der Leitungsweg wird auf der
  Schaltplanseite markiert (nur Liebherr).
- **BMK-Seiten:** Kennzeichen auf der Karte (Messpunkt, Bauteil an der Leitung, LSB-Teilnehmer, Sicherung) sind Links
  auf die Seite der Original-BMK-Liste, auf der das Bauteil steht (fahrzeugeigene Fassung, wenn vorhanden). Ebenso sind die
  Treffer der Bauteilsuche in der Fahrzeugakte anklickbar (`server/bmk-pages.js`).
- **Sicherungen:** Aus den Blättern „Sicherungsbelegung“ des Schaltplans (Beschreibung – BMK – Wert – Farbe, Tabelle
  `kb_fuse_assignments`) ordnet die Karte Sicherungen zu (`server/fuses.js`): Schaltausgang in der Ausgangsliste
  („LSB_BKE1 AUSGÄNGE ( A2.3; A2.4 )“ → F416), LSB-Teilnehmer → Sicherung seines LSB-Strangs („LSB3“ → F442),
  Versorgung des Steuergeräts bei Versorgungs-/Kommunikationsfehlern, sonst Verbraucher über den Namen
  („Zentralschmierung“). Ohne Treffer dort zählt eine direkt in der Leitung gezeichnete Sicherung. Bei Versorgungs-,
  Strom- und Unterbrechungsfehlern sowie bei LSB-Teilnehmern, die sich nicht melden, ist „Sicherung prüfen“ der
  erste Schaltplan-Schritt. Mehrere Codes eines Auftrags an derselben Sicherung werden markiert.
- **Demag/Tadano AC:** Die Codes der Kransteuerung („E502 Längengeber Teleskop defekt“) kommen aus Kapitel 15.4.1 der
  Bedienungsanleitung (`npm run fehlercodes:anleitung`), die Karte verlinkt die Seite der Anleitung und sucht das
  Schaltplanblatt über Stichworte („📐 Schaltplan Blatt … (Stichwort)“). Die Fehlerliste des Lenkcomputers
  (Hinterachslenkung SLC 019 103, Codes „L40-02“ = Ort-Fehlerart) liest `scripts/slc-fehlerliste.py` aus und
  `npm run fehlercodes:import` übernimmt sie. Eingescannte Schaltpläne (TIF) werden mit Tesseract erkannt
  (`scripts/scan-index.py`) und mit `npm run handbuch:import -- … --seiten` übernommen.
- **Liebherr-Motoren:** Die BMK-Liste der Motoren D846/D934/D9508 (`bauteilliste-motor`) macht Motorbauteile wie
  B713 oder Y731 auf den Karten anklickbar.
- **Fehler melden:** Jede Karte hat unten „⚠ Fehler melden“. Der Mechaniker wählt, was nicht stimmt (Bauteil, Prüfschritt,
  Schaltplan/Stecker, Handbuchseite, Sonstiges) und beschreibt es kurz. Alle Admins bekommen eine Nachricht im Posteingang
  (und per Telegram, falls verbunden) mit Code, Modell, Fahrzeug und Auftrag; im Auftragsverlauf steht ein Eintrag
  (`POST /api/kb/hilfe-meldung`).

Die Prüfabläufe ersetzen keine Herstellervorgaben; Sicherheitseinrichtungen werden in keinem Schritt überbrückt.

### Fahrzeugseite nach dem QR-Scan

Oben in der App ist für alle Rollen der Knopf **„📷 Scannen“**. Er liest den QR-Code
live mit der Kamera (braucht HTTPS) oder per **„Foto vom QR-Code“** (geht auch ohne HTTPS);
notfalls lässt sich die Fahrzeugnummer eintippen. Erkannt werden die Mängelmelder-Aufkleber
(`…/?v=004`) und die Aufkleber der Werkstatt-Plattform (`004|GMK 5120 L|SO-FB 4004`).

- **Fahrer** sehen alle offenen Mängel des Fahrzeugs (auch von Kollegen) mit Bearbeitungsstand
  und **voraussichtlichem Reparaturtermin**, dazu die in den letzten 30 Tagen erledigten, und
  können direkt einen neuen Mangel melden. Fotos und Ablehnungsgründe sehen sie nur bei
  eigenen Meldungen.
- **Werkstatt** sieht die **Fahrzeugakte** mit den Reitern oben. Unter „Aufträge & Historie“
  stehen offene und erledigte Aufträge zusammen mit der Reparaturhistorie der Plattform; die
  Suche (z. B. „Hydraulik“) durchsucht alles auf einmal, die Übersicht zeigt die häufigsten
  Bereiche – so fallen wiederkehrende Fehler auf. Fehlercodes aus offenen Meldungen werden
  automatisch erkannt und mit Messpunkt und passendem Schaltplan-Blatt angezeigt.
- Aus dem geöffneten Auftrag führt **„📁 Fahrzeugakte“** direkt in die Akte; Aufträge lassen sich
  dort wieder öffnen. Im Auftrag trägt die Werkstatt den **voraussichtlichen Termin** ein.

**Tipp für Fahrer:** Seite im Browser öffnen → Menü → „Zum Startbildschirm“ (Android: Chrome,
iPhone: Safari → Teilen → „Zum Home-Bildschirm“).

---

## f) Update auf eine neue Version

Vor jedem Update ein Backup machen (siehe g). Das Datenbankschema wird beim Start automatisch
migriert.

**Docker**
```bash
cd /opt/maengelmelder
sudo docker compose exec app npm run backup
# neues ZIP entpacken und Programmdateien überschreiben – .env und Caddyfile behalten
sudo unzip -o ~/maengelmelder-1.1.0.zip -d /tmp/mm && sudo rsync -a --exclude .env --exclude Caddyfile --exclude docker-compose.yml /tmp/mm/maengelmelder-1.1.0/ ./
sudo docker compose up -d --build
sudo docker image prune -f
```
(Änderungen an `docker-compose.yml` der neuen Version ggf. von Hand übernehmen.)

**Ohne Docker**
```bash
sudo systemctl stop maengelmelder           # bzw. pm2 stop maengelmelder
cd /opt/maengelmelder && sudo -u maengelmelder npm run backup
sudo unzip -o ~/maengelmelder-1.1.0.zip -d /tmp/mm && sudo rsync -a --exclude .env --exclude data /tmp/mm/maengelmelder-1.1.0/ ./
sudo npm ci --omit=dev
sudo systemctl start maengelmelder
```

Die Handys laden die neue Oberfläche automatisch, weil der Service Worker „Netz zuerst“ nutzt.

---

## g) Backup und Wiederherstellung

`npm run backup` erstellt ein Archiv `maengelmelder-backup-JJJJMMTT-HHMMSS.tar.gz` (Zeit in UTC) mit
- der Datenbank: eine konsistente Kopie über die SQLite-Backup-API, auch bei laufendem Betrieb,
- dem kompletten Upload-Ordner (Fotos/Videos),
- den Fahrzeugdokumenten (`data/archiv/fahrzeug`, Einsatz- und Prüfberichte).

Mit `npm run backup -- --voll` kommen die Hersteller-Handbücher und Schaltpläne (`data/archiv/handbuch`,
ca. 1 GB) dazu; sie ändern sich selten, eine Vollsicherung nach jeder Übernahme genügt.
Beim Wiederherstellen entpackt `tar` den Ordner `archiv/` mit nach `data/`.

Ziel: `BACKUP_DIR` (Standard `data/backups`) oder als Argument: `npm run backup -- /pfad/ziel`.
Es bleiben die neuesten `BACKUP_KEEP` Archive (Standard 14), ältere werden gelöscht.

> Ein Backup auf demselben Server schützt nicht vor Plattenausfall. Archive regelmäßig auf
> ein anderes System kopieren (NAS, rsync, Cloud-Speicher).

### Täglich per Cron (Linux)

```bash
sudo crontab -e
```
Ohne Docker (02:30 Uhr täglich):
```
30 2 * * * cd /opt/maengelmelder && sudo -u maengelmelder /usr/bin/npm run -s backup >> /var/log/maengelmelder-backup.log 2>&1
```
Mit Docker (Archiv zusätzlich aus dem Volume auf den Host kopieren):
```
30 2 * * * cd /opt/maengelmelder && docker compose exec -T app npm run -s backup >> /var/log/maengelmelder-backup.log 2>&1 && mkdir -p /var/backups/maengelmelder && docker compose cp app:/app/data/backups/. /var/backups/maengelmelder/
```

### Windows

Aufgabenplanung → Einfache Aufgabe → täglich → Programm `C:\Program Files\nodejs\npm.cmd`,
Argumente `run backup`, Starten in `C:\Maengelmelder`.

### Wiederherstellung

**Ohne Docker**
```bash
sudo systemctl stop maengelmelder
cd /opt/maengelmelder
sudo mv data data.alt-$(date +%F)                          # alten Stand aufheben
sudo mkdir data && sudo tar xzf /pfad/maengelmelder-backup-XXXX.tar.gz -C data --strip-components=1
sudo chown -R maengelmelder:maengelmelder data
sudo systemctl start maengelmelder
```
(Windows: `tar -xzf backup.tar.gz -C data --strip-components=1`. `tar` ist ab Windows 10 und
Server 2019 eingebaut.)

**Docker**
```bash
cd /opt/maengelmelder
sudo docker compose stop app
sudo docker compose run --rm --no-deps -u root -v /pfad/zum/backup.tar.gz:/restore.tar.gz:ro app \
  sh -c 'rm -rf /app/data/maengelmelder.db* /app/data/uploads && tar xzf /restore.tar.gz -C /app/data --strip-components=1 && chown -R node:node /app/data'
sudo docker compose start app
```

---

## Konfiguration (.env)

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `3000` | Port des Node-Servers |
| `BASE_URL` | `http://localhost:PORT` | Öffentliche Adresse, steht in den QR-Codes. Mit `https://` wird das Cookie `Secure`. |
| `DATA_DIR` | `./data` | Datenbank `maengelmelder.db` + `uploads/` (+ `backups/`) |
| `ADMIN_PASSWORD` | leer | Passwort für `admin` beim allerersten Start; leer = Zufallspasswort im Log |
| `COOKIE_SECURE` | automatisch | `true`/`false`; leer = `true` bei `https://`-BASE_URL |
| `MAX_UPLOAD_MB` | `50` | Höchstgröße je Datei (max. 8 Dateien pro Meldung) |
| `SESSION_DAYS` | `90` | Gültigkeit einer Anmeldung, gleitend verlängert |
| `HOST` | `0.0.0.0` | Bind-Adresse (`127.0.0.1` hinter lokalem Reverse-Proxy) |
| `TRUST_PROXY` | `loopback, linklocal, uniquelocal` | Proxys, deren `X-Forwarded-For` vertraut wird |
| `BACKUP_DIR` | `DATA_DIR/backups` | Ziel für `npm run backup` |
| `BACKUP_KEEP` | `14` | Anzahl aufbewahrter Backups (0 = alle) |
| `BCRYPT_ROUNDS` | `12` | Kostenfaktor für Passwort-Hashes |
| `PLATFORM_BACKUP_DIR` | `/var/backups/werkstatt` | Sicherungen der Werkstatt-Plattform (Quelle der Übernahme) |
| `PLATFORM_UPLOAD_DIR` | `/var/backups/werkstatt/uploads/uploads` | Spiegel ihrer Dateien |
| `ARCHIVE_DIR` | `DATA_DIR/archiv` | eigene Ablage für Handbücher, Schaltpläne, Fahrzeugdokumente |
| `TELEGRAM_BOT_TOKEN` | leer | Telegram-Benachrichtigung (leer = aus) |
| `DISPO_EMAIL` | leer | Empfänger im „Mail an die Dispo“-Link |
| `PYTHON_BIN` | `.venv/bin/python`, sonst `python3` | Python mit PyMuPDF für das Einlesen neuer Fahrzeuge |
| `ANTHROPIC_API_KEY` | leer | KI-Reparaturvorschlag (leer = aus) |
| `AI_MODEL` | `claude-opus-5-5` | Modell für den Vorschlag; `AI_ENABLED=false` schaltet trotz Schlüssel ab |

Wird `MAX_UPLOAD_MB` erhöht, auch das Upload-Limit im Reverse-Proxy anpassen
(Caddy `request_body max_size`, nginx `client_max_body_size`).

---

## Entwicklung, Tests, Paket bauen

```bash
npm install
npm run dev        # Server mit automatischem Neustart bei Änderungen
npm test           # automatisierte Tests (node:test)
npm run seed       # Demo-Fahrzeuge und Testbenutzer
npm run import:fuhrpark -- datei.csv --pruefen   # Fuhrpark-Import (siehe Abschnitt e)
npm run benutzer:zusammenfuehren -- <von> <nach> [--passwort-uebernehmen]   # zwei Konten einer Person zusammenführen
npm run package    # erzeugt dist/maengelmelder-<version>.zip (ohne node_modules und Daten)
npm run icons      # PNG-Icons aus dem Motiv neu erzeugen
```

Die Tests (`test/api.test.js`) starten den Server mit einer temporären Datenbank und prüfen u. a.
Login (inkl. Cookie-Flags, Rate-Limit, CSRF), Meldung mit Foto anlegen, Auftrag erstellen und
Meldung anhängen, Status, Zeit- und Materialbuchung, Abschluss (Meldungen werden „Behoben“,
Fahrzeug wieder einsatzbereit), Ablehnung sowie die Rechteprüfung (Fahrer darf keine Aufträge
ändern, Werkstatt keine Verwaltung).

Version erhöhen: `version` in `package.json` ändern, dann `npm run package`.

---

## Aufbau und API

```
server/            Backend (Express)
  index.js         Start, erstes Admin-Konto, Shutdown
  app.js           Express-App: Middleware, Routen, statische Dateien
  config.js        Umgebungsvariablen
  db.js            SQLite-Schema und Migrationen (Tabelle schema_version)
  auth.js          Passwörter, Sessions, Rollenprüfung
  middleware.js    Sicherheits-Header, CSRF-Prüfung, Login-Rate-Limit, Fehlerbehandlung
  http.js          Eingabevalidierung, Fehlerklasse
  services.js      Fachlogik: Nummernkreise, Fahrzeugstatus, Abfragen
  uploads.js       multer-Konfiguration
  routes/          auth, users, vehicles, reports, orders, misc (Dateien, Kennzahlen)
public/            Oberfläche ohne Build-Schritt (HTML, CSS, ES-Module)
  js/constants.js  Fachkonstanten – auch vom Server importiert
  js/views/        Ansichten: Login, Melden, Meine Meldungen, Werkstatt, Auftrag, Verwaltung, Konto
  druck/           Druckseiten (Auftrag, QR-Aufkleber)
  sw.js            Service Worker (nur Oberfläche)
scripts/           seed, backup, package, make-icons, import-fuhrpark
server/fleet.js    Fuhrpark-Import (CSV-Parser, Kategorie-Erkennung, Abgleich)
deploy/            systemd-Unit, pm2-Konfiguration, nginx-Beispiel
test/              automatisierte Tests
```

### Datenbank

| Tabelle | Inhalt |
|---|---|
| `users` | Benutzer, bcrypt-Hash, Rolle, aktiv, „muss Passwort ändern“ |
| `sessions` | SHA-256 des Session-Tokens, Ablaufzeit |
| `vehicles` | Nr., Bezeichnung, Kennzeichen, Typ, aktiv; FIN, Baujahr, Standort, Notizen (ab Schema 2) |
| `reports` | Meldungen (Nr. 1001…), Einsatzbereitschaft, km/Bh, Standort, Status `neu`/`auftrag`/`abgelehnt`/`behoben` |
| `report_areas` | betroffene Bereiche je Meldung (Mehrfachauswahl) |
| `attachments` | Fotos/Videos (zufällige ID, MIME-Typ, Größe) |
| `orders` | Aufträge `WA-JJ-0001`, Status, Mechaniker, Abschlussbericht |
| `time_entries`, `materials` | Arbeitszeiten und Material je Auftrag |
| `order_events` | Verlauf je Auftrag |
| `counters` | laufende Nummern (Meldungen, Aufträge je Jahr) |
| `dispo_requests`, `appointments` | Mängelberichte an die Dispo, Terminvorschläge (ab Schema 4) |
| `messages` | Posteingang je Benutzer: Art, Titel, Text, Ziel-Route, gelesen (ab Schema 5) |
| `report_analyses` | Fehleranalyse je Meldung (Fakten, KI-Vorschlag); `users.is_meister`, Rolle `mechaniker` (ab Schema 6) |
| `repair_findings` | Erfahrung zu Fehlercodes beim Abschluss: Ursache, getauschtes Teil, Fehler danach weg (ab Schema 7) |
| `kb_schematic_pins`, `kb_schematic_wires`, `kb_schematic_tags` | Schaltplan-Index: Pins mit Leitung, Signal und Klartext, Leitungslage, Kennzeichen mit Lage je Seite (ab Schema 8, `npm run schaltplan:import`) |
| `kb_fuse_assignments` | Sicherungsbelegung aus dem Schaltplan: Sicherung, Wert, Farbe, Verbraucher (ab Schema 9, `npm run schaltplan:import`) |
| `inspections`, `inspection_log` | Prüffristen je Fahrzeug (Intervall Monate/Bh, Fälligkeit, Erinnerungsstufe) und Prüfnachweise (ab Schema 10) |
| `schema_version` | Schema-Version für Migrationen |

### REST-API (`/api`, JSON)

| Methode und Pfad | Rolle | Zweck |
|---|---|---|
| `GET /health` | – | Health-Check |
| `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | – | Anmeldung |
| `POST /auth/password` | angemeldet | eigenes Passwort ändern |
| `GET /vehicles` | Fahrer | aktive Fahrzeuge mit Status (`?all=1` ab Werkstatt) |
| `POST /vehicles`, `PATCH /vehicles/:id` | Admin | Fahrzeuge verwalten |
| `POST /vehicles/import` | Admin | Fuhrpark-CSV übernehmen (`{csv, dry_run, default_type, deactivate_missing}`) |
| `GET /vehicles/:id/qr.svg` | Werkstatt | QR-Code |
| `POST /reports` (multipart) | Fahrer | Meldung mit Dateien `files` |
| `GET /reports/mine` | Fahrer | eigene Meldungen mit Fortschritt |
| `GET /reports/inbox` | Werkstatt | neue Meldungen + offene Aufträge je Fahrzeug |
| `POST /reports/:id/order` (`{mechanic_id}`), `/attach`, `/reject` | Meister | zuordnen (Auftrag anlegen) / anhängen / ablehnen |
| `PATCH /reports/:id/readiness` | Meister | Einsatzbereitschaft festlegen (`{readiness}`) |
| `POST /reports/:id/analysis` (`{ai}`), `GET /reports/:id/analysis` | Meister / Mechaniker des Auftrags | Fehleranalyse erstellen / lesen |
| `GET /orders/mine` | Mechaniker | eigene Aufträge |
| `GET /messages`, `GET /messages/count`, `POST /messages/:id/read`, `POST /messages/read-all` | alle | Posteingang |
| `GET /orders/board`, `GET /orders/archive?q=` | Werkstatt | Board, Archiv |
| `GET /orders/:id`, `PATCH /orders/:id` | Werkstatt | Detail; Status, Mechaniker, Berichtsentwurf |
| `POST /orders/:id/time`, `DELETE …/time/:id` | Werkstatt | Arbeitszeit |
| `POST /orders/:id/material`, `DELETE …/material/:id` | Werkstatt | Material |
| `POST /orders/:id/complete` | Werkstatt | Abschluss (Meldungen → Behoben) |
| `GET /dashboard` | Werkstatt | Kennzahlen, neueste kritische Meldung |
| `GET /users/mechanics` | Werkstatt | Mechaniker-Auswahl |
| `GET/POST /users`, `PATCH /users/:id`, `POST /users/:id/password` | Admin | Benutzerverwaltung |
| `GET /files/:id` | angemeldet | Foto/Video (Fahrer nur eigene) |
| `POST/PATCH/DELETE /vehicles/:id/repairs[/:rid]` | Werkstatt | Reparaturhistorie pflegen |
| `POST/PATCH/DELETE /vehicles/:id/datasheets[/:did]` | Werkstatt | Datenblätter (`{title, rows: [[…]]}`) |
| `POST /vehicles/:id/documents` (multipart `file`), `PATCH/DELETE …/:docId` | Werkstatt | Dokumente (PDF) |
| `POST /orders/:id/suggestion` | Werkstatt | KI-Reparaturvorschlag |
| `GET /dispo/form/:vehicleId`, `POST /dispo/pdf`, `POST /dispo` | Werkstatt | Mängelbericht: Vorbelegung, PDF, Übergabe |
| `GET /dispo?status=`, `GET /dispo/:id`, `GET /dispo/:id/pdf`, `GET /dispo/counts`, `GET /dispo/calendar?month=` | Dispo, Werkstatt | Berichte, PDF, Zähler, Kalender |
| `POST /dispo/:id/appointments` | Dispo | Termin vorschlagen |
| `POST /dispo/appointments/:aid` (`{action}`) | Werkstatt / Dispo | bestätigen, ablehnen / Vorschlag zurückziehen |
| `POST /dispo/:id/status` | Werkstatt | erledigt, zurückgezogen, wieder offen |
| `GET /users/telegram/chats`, `POST /users/:id/telegram-test` | Admin | Telegram verknüpfen und testen |
| `GET /inspections`, `GET /inspections/counts`, `GET /inspections/vehicle/:vid`, `GET /inspections/:id/log` | Mechaniker, Werkstatt, Dispo | Prüffristen mit Ampel, Zähler, Nachweise |
| `POST /inspections`, `PATCH/DELETE /inspections/:id` | Werkstatt | Prüffrist anlegen, ändern, löschen |
| `POST /inspections/:id/done` (`{done_date, hours, result, note, next_due_date?, next_due_hours?}`) | Werkstatt | Prüfung erledigt, nächste Fälligkeit |

Fehler kommen als `{"error": "deutsche Meldung"}` mit passendem HTTP-Status.

---

## Sicherheit

- Passwörter mit bcrypt (Kosten 12), Login-Antwortzeit gleich für unbekannte Benutzer
- Session-Token zufällig (256 Bit), in der DB nur als SHA-256 gespeichert; Cookie `HttpOnly`,
  `SameSite=Lax`, `Secure` bei HTTPS
- Rate-Limit am Login: 10 Fehlversuche je Benutzername bzw. 20 je IP in 15 Minuten
- CSRF-Schutz: schreibende Anfragen nur als JSON/Multipart und nur mit passendem `Origin`
  (bzw. `Sec-Fetch-Site: same-origin`)
- Jede API-Route prüft die Rolle serverseitig; Fahrer sehen nur eigene Meldungen und Dateien
- Eingaben serverseitig validiert (Länge, Zahlenbereiche, erlaubte Werte); Ausgaben in der
  Oberfläche konsequent escaped (Template-Funktion `html`)
- Content-Security-Policy ohne Inline-Skripte, `X-Frame-Options: DENY`, `nosniff`
- Uploads: nur `image/*` und `video/*` (ohne SVG), zufällige Dateinamen, Auslieferung nur an
  angemeldete Benutzer mit `Content-Security-Policy: sandbox`
- Keine externen CDNs, keine Google Fonts, keine Tracker (DSGVO); System-Schriften

---

## Entscheidungen

Die Anforderungen ließen einige Punkte offen. So ist es umgesetzt:

**Fachlich**
- **Mechaniker = Benutzer** mit Rolle Werkstatt oder Admin. Je Auftrag gibt es einen
  verantwortlichen Mechaniker; Arbeitszeiten können für jeden Mechaniker gebucht werden.
- **Eine Meldung wird genau einmal entschieden** (Auftrag, Anhängen oder Ablehnen), nur solange
  sie „neu“ ist. Eine Ablehnung ist endgültig; bei Bedarf meldet der Fahrer neu.
- **Anhängen** geht nur an nicht erledigte Aufträge desselben Fahrzeugs.
- **Abschluss erfordert einen Abschlussbericht.** Abgeschlossene Aufträge sind schreibgeschützt
  und können nicht wieder geöffnet werden. Für Nacharbeit gibt es eine neue Meldung bzw. einen
  neuen Auftrag.
- **„Erledigt“ nur über „Auftrag abschließen“**, nicht über den Status-Schalter. So gibt es
  immer einen Bericht und die Meldungen werden zuverlässig „Behoben“.
- **Fahrzeugstatus wird berechnet**, nicht gespeichert. Offen sind Meldungen mit Status „neu“
  oder „Auftrag“.
- **km-Stand und Betriebsstunden** sind beide optional und für alle Fahrzeugtypen erfassbar
  (Krane haben oft beides).
- **Standort:** Freitext plus optional GPS-Position über den Button (öffnet OpenStreetMap nur
  beim Anklicken).
- **Nummern:** Meldungen laufen fortlaufend ohne Jahreswechsel (M-1001 …), Aufträge beginnen
  jedes Kalenderjahr (deutsche Zeit) neu bei WA-JJ-0001.
- **Zeitstempel** werden als UTC (ISO 8601) gespeichert und in `Europe/Berlin` im deutschen
  Format angezeigt. Arbeitszeiten haben ein Kalenderdatum (ohne Uhrzeit).
- **Fahrzeuge und Benutzer werden nie gelöscht**, nur deaktiviert, damit die Historie
  vollständig bleibt.
- **Fuhrpark-Anbindung als Import**, nicht als Live-Verbindung: Die Plattform-Datenbank liegt
  in einem Docker-Netz ohne Zugang von außen. Der CSV-Export braucht keine Änderung an der
  Plattform und keine geteilten Zugangsdaten. Abgleich durch erneuten Import, z. B. per Cron.
- **Fahrzeugart „Anhänger“** zusätzlich zu Kran/LKW/PKW, weil der Fuhrpark der Plattform viele Anhänger und Auflieger enthält.
- **Plattform-Daten als Kopie**, täglich abgeglichen: Die Plattform-Datenbank liegt im Docker-Netz ohne Zugang; ihre Sicherung ist für den Benutzer `werkstatt` lesbar. Volltextsuche über SQLite FTS5 (Umlaute egal).
- **Fahrer sehen beim Scan auch Meldungen von Kollegen** (Status, Termin, Beschreibung), damit derselbe Mangel nicht mehrfach gemeldet wird – ohne Namen, Fotos und Ablehnungsgründe.
- **Material-Einheit** ist Freitext mit Vorschlagsliste (Stk, l, kg, m, Satz, Paar, Pausch.).
- „Wartet auf Teile“ sieht der Fahrer als „In Arbeit – wartet auf Teile“.

**Anmeldung und Sicherheit**
- **Eine Sitzungsdauer für alle Rollen** (`SESSION_DAYS`, Standard 90 Tage), gleitend
  verlängert. Passwortänderung, Passwort-Reset, Rollenänderung und Deaktivierung beenden
  bestehende Sitzungen.
- **Pflicht zum Passwortwechsel** für das erste Admin-Konto und standardmäßig für vom Admin
  gesetzte Passwörter (abwählbar). Bis dahin sperrt der Server alle anderen API-Aufrufe.
- Es muss immer **mindestens ein aktiver Admin** bleiben; man kann sich nicht selbst die
  Admin-Rolle entziehen.
- Das **Rate-Limit** liegt im Arbeitsspeicher (keine Zusatzsoftware). Ein Neustart setzt es
  zurück.
- **SVG-Uploads sind gesperrt**, obwohl SVG ein `image/*`-Typ ist, weil SVG Skripte enthalten
  kann.

**Oberfläche**
- **Hash-Routen** (`#/melden`, `#/werkstatt/board/auftrag/12` …), kein Build-Schritt. Der
  Zurück-Button schließt die Auftrags-Seitenleiste.
- **Auto-Aktualisierung** alle 20 s, nur wenn der Tab sichtbar ist. Listen werden nur bei
  Änderungen neu gezeichnet, und nicht, während jemand im Eingang tippt oder auswählt. Die
  Auftrags-Seitenleiste aktualisiert sich nicht von selbst, damit keine Eingaben verloren gehen.
- **Alarm bei „Nicht einsatzbereit“:** rotes Banner, bis es mit „OK“ quittiert wird (gespeichert
  je Gerät). Der Ton wird per Web Audio erzeugt (keine Audiodatei) und muss einmal per Klick
  eingeschaltet werden, weil Browser Ton ohne Benutzeraktion blockieren.
- **Bilder** werden im Browser auf max. 1600 px als JPEG (Qualität 85 %) verkleinert. Kann der
  Browser ein Format nicht lesen (z. B. HEIC außerhalb von Safari), wird das Original gesendet.
  Videos werden nicht verändert.
- **Uploads mit Fortschrittsanzeige.** Bei Fehlern bleibt das Formular samt Fotos erhalten und
  kann erneut gesendet werden.
- **QR-Scan in der App** nur dort, wo der Browser `BarcodeDetector` hat (Chrome/Edge auf
  Android). Auf dem iPhone wird der Button ausgeblendet; dort scannt die Kamera-App den
  Aufkleber.
- **Service Worker „Netz zuerst“:** Online kommt immer die aktuelle Version, offline wenigstens
  die Oberfläche. API und Druckseiten laufen nie über den Cache.
- **QR-Aufkleber:** 3 × 5 je A4 (ca. 63 × 55 mm) mit Nr., Kennzeichen und Bezeichnung.

**Betrieb**
- **Docker-Image auf Debian-slim** (nicht Alpine), weil `better-sqlite3` dafür zuverlässig
  fertige Binärdateien hat.
- **Backup als `.tar.gz`**, weil es streamend auch große Video-Ordner schafft und `tar` auf
  Linux sowie Windows 10/Server 2019+ eingebaut ist. Das **Programmpaket ist ein `.zip`**. Beides
  wird ohne Zusatzpakete erzeugt.
- **Daten im Docker-Volume** statt Bind-Mount, damit es keine Rechteprobleme mit dem
  Nicht-root-Benutzer gibt.
- Zusätzliche, optionale Variablen über die Vorgabe hinaus: `HOST`, `TRUST_PROXY`, `BACKUP_DIR`,
  `BACKUP_KEEP`, `BCRYPT_ROUNDS`.

**Hochzeit mit der Werkstatt-Plattform**
- **Übernahme statt Dauer-Abgleich:** Zwei führende Systeme würden sich gegenseitig überschreiben.
  Der Mängelmelder wird Eigentümer; ein erneuter Lauf ergänzt nur (Zuordnung über `platform_map`
  bzw. `platform_id`), Herstellerdaten werden ersetzt.
- **Plattform-Passwörter (Argon2id) bleiben gültig** und werden beim ersten Login auf bcrypt umgestellt
  (`hash-wasm`, reines WebAssembly, kein Compiler nötig).
- **Rolle Dispo außerhalb der Rangfolge** Fahrer < Werkstatt < Admin – wie in der Plattform sieht die
  Dispo nur ihren Bereich. Admins dürfen alles, auch Termine vorschlagen.
- **Bestätigter Dispo-Termin = voraussichtlicher Termin** der Aufträge, damit die Fahrer beim Scan
  dieselbe Auskunft bekommen wie die Werkstatt.
- **PDF mit `pdf-lib`** (rein JavaScript) auf der Original-Firmenvorlage; die Mängelliste wird Zeile
  für Zeile auf die Linien der Vorlage gesetzt (26 je Seite). Fotos nur JPEG/PNG (pdf-lib kann kein WebP/HEIC).
- **Datenblätter werden als Tabelle bearbeitet** („Zelle | Zelle“ je Zeile). Die Word-Formatierung
  übernommener Blätter bleibt, bis jemand sie ändert.
- **KI über das offizielle Anthropic-SDK** mit strukturierter Antwort (JSON-Schema); lehnt das Modell ab,
  übernimmt serverseitig ein Ersatzmodell (`fallbacks: "default"`).

---

## Bekannte Grenzen

- **Nur eine Server-Instanz** (SQLite). Für eine Werkstatt mit einigen Dutzend Nutzern reicht
  das gut; für mehrere Standorte mit hoher Last wäre PostgreSQL nötig.
- **Kein Offline-Melden:** Ohne Netz kann die Oberfläche öffnen, aber keine Meldung senden. Die
  Eingaben bleiben im Formular, bis das Senden klappt.
- **Keine Push-Benachrichtigungen oder E-Mails an Fahrer.** Werkstatt und Dispo können Telegram
  nutzen; Fahrer sehen den Stand über „Meine Meldungen“ und beim Scan.
- **Kein E-Mail-Versand** aus der App (der Mängelbericht geht per „Mail an die Dispo öffnen“ aus dem
  eigenen Mailprogramm oder direkt in der App an die Dispo).
- Das Login-Rate-Limit gilt je Serverprozess und wird beim Neustart zurückgesetzt.
- Einzelne Dateien im Backup dürfen höchstens 8 GB groß sein (tar-Format ustar).

## Grove GMK: CCS-Codes, Schaltplan, Einsatzberichte

Grove liefert keine Fehlercodeliste. Codes der Kransteuerung CCS („6415.2.30.52“ = Komponente, Fehlerart, Steuereinheit,
Index) werden gedeutet (`server/grove.js`): Steuergerät und Anschluss aus dem Schaltplan, Versorgungssicherungen aus der
Betriebsanleitung, Bauteil und Lösung aus Einsatzberichten des Kundendienstes (`kb_service_cases`). Warn- und
Störmeldungen zeigen passende Bauteile aus dem Plan.

```
python scripts/grove-index.py grove.json GMK5150XL:schaltplan:GMK_5150XL_ele.pdf GMK5120L:schaltplan-004:…   # braucht PyMuPDF
python scripts/grove-berichte.py berichte.json "<Fahrzeugordner>" …     # ohne Namen und Telefonnummern
npm run handbuch:import -- GMK5150XL schaltplan "Schaltplan" GMK_5150XL_ele.pdf --seiten grove.json
npm run schaltplan:import -- grove.json
npm run grove:import -- --bauteile grove.json --berichte berichte.json
```

Nur für Pläne mit echtem Text (4080 L, 5120 L, 5150 XL). Der Plan des 3060 L besteht überwiegend aus Bildern.
