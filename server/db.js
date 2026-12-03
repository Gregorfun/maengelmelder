import Database from 'better-sqlite3';

/**
 * Migrationen: Index 0 bringt die DB auf Version 1, Index 1 auf Version 2 usw.
 * Bestehende Einträge NIE ändern – für Änderungen immer eine neue Migration anhängen.
 */
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id                    INTEGER PRIMARY KEY,
    username              TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name          TEXT NOT NULL,
    password_hash         TEXT NOT NULL,
    role                  TEXT NOT NULL CHECK (role IN ('fahrer','werkstatt','admin')),
    active                INTEGER NOT NULL DEFAULT 1,
    must_change_password  INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL
  );

  CREATE TABLE sessions (
    token_hash    TEXT PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at    TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    last_seen_at  TEXT NOT NULL
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);

  CREATE TABLE vehicles (
    id          INTEGER PRIMARY KEY,
    number      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name        TEXT NOT NULL,
    plate       TEXT NOT NULL DEFAULT '',
    type        TEXT NOT NULL CHECK (type IN ('kran','lkw','pkw')),
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  CREATE TABLE counters (
    name   TEXT PRIMARY KEY,
    value  INTEGER NOT NULL
  );

  CREATE TABLE orders (
    id            INTEGER PRIMARY KEY,
    number        TEXT NOT NULL UNIQUE,
    vehicle_id    INTEGER NOT NULL REFERENCES vehicles(id),
    status        TEXT NOT NULL DEFAULT 'offen'
                  CHECK (status IN ('offen','in_arbeit','wartet_teile','erledigt')),
    mechanic_id   INTEGER REFERENCES users(id),
    final_report  TEXT NOT NULL DEFAULT '',
    created_by    INTEGER NOT NULL REFERENCES users(id),
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    completed_at  TEXT,
    completed_by  INTEGER REFERENCES users(id)
  );
  CREATE INDEX idx_orders_status ON orders(status, completed_at);
  CREATE INDEX idx_orders_vehicle ON orders(vehicle_id);

  CREATE TABLE reports (
    id               INTEGER PRIMARY KEY,
    number           INTEGER NOT NULL UNIQUE,
    vehicle_id       INTEGER NOT NULL REFERENCES vehicles(id),
    reporter_id      INTEGER NOT NULL REFERENCES users(id),
    readiness        TEXT NOT NULL CHECK (readiness IN ('nicht','eingeschraenkt','kann_warten')),
    description      TEXT NOT NULL,
    odometer_km      INTEGER,
    operating_hours  REAL,
    location_text    TEXT NOT NULL DEFAULT '',
    latitude         REAL,
    longitude        REAL,
    status           TEXT NOT NULL DEFAULT 'neu'
                     CHECK (status IN ('neu','auftrag','abgelehnt','behoben')),
    order_id         INTEGER REFERENCES orders(id),
    reject_reason    TEXT,
    decided_by       INTEGER REFERENCES users(id),
    decided_at       TEXT,
    resolved_at      TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );
  CREATE INDEX idx_reports_status ON reports(status);
  CREATE INDEX idx_reports_vehicle ON reports(vehicle_id, status);
  CREATE INDEX idx_reports_reporter ON reports(reporter_id, created_at);
  CREATE INDEX idx_reports_order ON reports(order_id);

  CREATE TABLE report_areas (
    report_id  INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    area       TEXT NOT NULL,
    PRIMARY KEY (report_id, area)
  );

  CREATE TABLE attachments (
    id             TEXT PRIMARY KEY,
    report_id      INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    file_name      TEXT NOT NULL,
    original_name  TEXT NOT NULL,
    mime           TEXT NOT NULL,
    size           INTEGER NOT NULL,
    created_at     TEXT NOT NULL
  );
  CREATE INDEX idx_attachments_report ON attachments(report_id);

  CREATE TABLE time_entries (
    id           INTEGER PRIMARY KEY,
    order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    mechanic_id  INTEGER NOT NULL REFERENCES users(id),
    work_date    TEXT NOT NULL,
    hours        REAL NOT NULL CHECK (hours > 0 AND hours <= 24),
    activity     TEXT NOT NULL,
    created_by   INTEGER NOT NULL REFERENCES users(id),
    created_at   TEXT NOT NULL
  );
  CREATE INDEX idx_time_order ON time_entries(order_id);

  CREATE TABLE materials (
    id          INTEGER PRIMARY KEY,
    order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    article_no  TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL,
    quantity    REAL NOT NULL CHECK (quantity > 0),
    unit        TEXT NOT NULL,
    created_by  INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL
  );
  CREATE INDEX idx_materials_order ON materials(order_id);

  CREATE TABLE order_events (
    id          INTEGER PRIMARY KEY,
    order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    user_id     INTEGER REFERENCES users(id),
    text        TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX idx_events_order ON order_events(order_id);
  `,
  // v2: Fuhrpark-Stammdaten (Übernahme aus der Werkstatt-Plattform)
  `
  ALTER TABLE vehicles ADD COLUMN vin TEXT NOT NULL DEFAULT '';
  ALTER TABLE vehicles ADD COLUMN year_built INTEGER;
  ALTER TABLE vehicles ADD COLUMN location TEXT NOT NULL DEFAULT '';
  ALTER TABLE vehicles ADD COLUMN notes TEXT NOT NULL DEFAULT '';
  `,
  // v3: Fahrzeugart „Anhänger“, voraussichtlicher Reparaturtermin, Daten der Werkstatt-Plattform
  {
    // Tabelle vehicles wird neu aufgebaut (CHECK lässt sich in SQLite nicht ändern) –
    // das geht nur mit abgeschalteten Fremdschlüsseln (SQLite-Doku „ALTER TABLE“, 12 Schritte).
    foreignKeysOff: true,
    sql: `
  CREATE TABLE vehicles_new (
    id          INTEGER PRIMARY KEY,
    number      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name        TEXT NOT NULL,
    plate       TEXT NOT NULL DEFAULT '',
    type        TEXT NOT NULL CHECK (type IN ('kran','lkw','pkw','anhaenger')),
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    vin         TEXT NOT NULL DEFAULT '',
    year_built  INTEGER,
    location    TEXT NOT NULL DEFAULT '',
    notes       TEXT NOT NULL DEFAULT ''
  );
  INSERT INTO vehicles_new (id, number, name, plate, type, active, created_at, updated_at, vin, year_built, location, notes)
    SELECT id, number, name, plate, type, active, created_at, updated_at, vin, year_built, location, notes FROM vehicles;
  DROP TABLE vehicles;
  ALTER TABLE vehicles_new RENAME TO vehicles;

  ALTER TABLE orders ADD COLUMN planned_date TEXT;

  -- Kopie aus der Werkstatt-Plattform (wird bei jedem Abgleich komplett ersetzt).
  -- Zuordnung zum Fahrzeug über die Fahrzeugnummer (= ID in der Plattform).
  CREATE TABLE legacy_repairs (
    id                INTEGER PRIMARY KEY,
    vehicle_number    TEXT NOT NULL COLLATE NOCASE,
    date              TEXT,
    description       TEXT NOT NULL DEFAULT '',
    description_html  TEXT,
    parts             TEXT,
    labor_hours       REAL,
    mileage_km        INTEGER,
    operating_hours   REAL,
    source            TEXT
  );
  CREATE INDEX idx_legacy_repairs_vehicle ON legacy_repairs(vehicle_number, date);

  CREATE TABLE legacy_datasheets (
    id              INTEGER PRIMARY KEY,
    vehicle_number  TEXT NOT NULL COLLATE NOCASE,
    title           TEXT NOT NULL,
    source_file     TEXT,
    rows_json       TEXT,
    html            TEXT,
    imported_at     TEXT
  );
  CREATE INDEX idx_legacy_datasheets_vehicle ON legacy_datasheets(vehicle_number);

  CREATE TABLE legacy_documents (
    id              INTEGER PRIMARY KEY,
    vehicle_number  TEXT NOT NULL COLLATE NOCASE,
    kind            TEXT,
    title           TEXT NOT NULL,
    doc_date        TEXT,
    stored_name     TEXT NOT NULL,
    original_name   TEXT
  );
  CREATE INDEX idx_legacy_documents_vehicle ON legacy_documents(vehicle_number);

  CREATE TABLE legacy_defect_lists (
    id              INTEGER PRIMARY KEY,
    vehicle_number  TEXT NOT NULL COLLATE NOCASE,
    list_date       TEXT,
    title           TEXT NOT NULL,
    text            TEXT,
    html            TEXT,
    source_file     TEXT
  );
  CREATE INDEX idx_legacy_defect_lists_vehicle ON legacy_defect_lists(vehicle_number, list_date);

  CREATE TABLE kb_error_codes (
    id           INTEGER PRIMARY KEY,
    crane_model  TEXT NOT NULL,
    code         TEXT NOT NULL,
    short_text   TEXT,
    long_text    TEXT,
    connector    TEXT,
    sheet        TEXT,
    lsb_address  TEXT,
    lsb_key      TEXT
  );
  CREATE INDEX idx_kb_errors_code ON kb_error_codes(crane_model, code);
  CREATE INDEX idx_kb_errors_lsb ON kb_error_codes(crane_model, lsb_key);

  CREATE TABLE kb_components (
    id           INTEGER PRIMARY KEY,
    crane_model  TEXT NOT NULL,
    wagon        TEXT,
    bmk          TEXT NOT NULL,
    area         TEXT,
    group_name   TEXT,
    title        TEXT,
    description  TEXT,
    lsb_address  TEXT,
    lsb_key      TEXT
  );
  CREATE INDEX idx_kb_components_bmk ON kb_components(crane_model, bmk);
  CREATE INDEX idx_kb_components_lsb ON kb_components(crane_model, lsb_key);

  CREATE TABLE kb_messages (
    id           INTEGER PRIMARY KEY,
    crane_model  TEXT NOT NULL,
    title        TEXT NOT NULL,
    details      TEXT,
    remedy       TEXT,
    page_no      INTEGER,
    source_file  TEXT
  );
  CREATE INDEX idx_kb_messages_model ON kb_messages(crane_model);

  CREATE TABLE kb_pages (
    id              INTEGER PRIMARY KEY,
    crane_model     TEXT NOT NULL,
    document        TEXT NOT NULL,
    document_title  TEXT NOT NULL,
    page_no         INTEGER NOT NULL,
    text            TEXT NOT NULL DEFAULT '',
    sheet_key       TEXT
  );
  CREATE INDEX idx_kb_pages_doc ON kb_pages(crane_model, document, page_no);
  CREATE INDEX idx_kb_pages_sheet ON kb_pages(crane_model, sheet_key);
  CREATE VIRTUAL TABLE kb_pages_fts USING fts5(
    text, content='kb_pages', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
  );

  CREATE TABLE legacy_sync (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    synced_at    TEXT NOT NULL,
    source_file  TEXT NOT NULL,
    source_time  TEXT,
    counts_json  TEXT NOT NULL
  );
  `,
  },
  // v4: Hochzeit mit der Werkstatt-Plattform – der Mängelmelder wird Hauptplattform.
  // Rolle „dispo“, E-Mail/Telegram je Benutzer, Dispo-Berichte mit Terminen, eigene Pflege
  // der Fahrzeugakte (Historie, Datenblätter, Dokumente) und Zuordnung übernommener Datensätze.
  {
    foreignKeysOff: true,
    sql: `
  CREATE TABLE users_new (
    id                    INTEGER PRIMARY KEY,
    username              TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name          TEXT NOT NULL,
    password_hash         TEXT NOT NULL,
    role                  TEXT NOT NULL CHECK (role IN ('fahrer','werkstatt','dispo','admin')),
    active                INTEGER NOT NULL DEFAULT 1,
    must_change_password  INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL,
    email                 TEXT NOT NULL DEFAULT '',
    telegram_chat_id      TEXT
  );
  INSERT INTO users_new (id, username, display_name, password_hash, role, active, must_change_password, created_at, updated_at)
    SELECT id, username, display_name, password_hash, role, active, must_change_password, created_at, updated_at FROM users;
  DROP TABLE users;
  ALTER TABLE users_new RENAME TO users;

  -- Historie gehört jetzt dem Mängelmelder: neue Einträge aus Aufträgen oder von Hand.
  -- platform_id = ID in der alten Plattform (nur bei übernommenen Einträgen).
  ALTER TABLE legacy_repairs ADD COLUMN platform_id INTEGER;
  ALTER TABLE legacy_repairs ADD COLUMN order_id INTEGER REFERENCES orders(id);
  ALTER TABLE legacy_repairs ADD COLUMN created_by INTEGER REFERENCES users(id);
  ALTER TABLE legacy_repairs ADD COLUMN updated_at TEXT;
  UPDATE legacy_repairs SET platform_id = id;
  CREATE UNIQUE INDEX idx_legacy_repairs_platform ON legacy_repairs(platform_id);
  CREATE UNIQUE INDEX idx_legacy_repairs_order ON legacy_repairs(order_id);

  ALTER TABLE legacy_datasheets ADD COLUMN platform_id INTEGER;
  ALTER TABLE legacy_datasheets ADD COLUMN updated_at TEXT;
  UPDATE legacy_datasheets SET platform_id = id;
  CREATE UNIQUE INDEX idx_legacy_datasheets_platform ON legacy_datasheets(platform_id);

  ALTER TABLE legacy_documents ADD COLUMN platform_id INTEGER;
  ALTER TABLE legacy_documents ADD COLUMN created_by INTEGER REFERENCES users(id);
  ALTER TABLE legacy_documents ADD COLUMN created_at TEXT;
  UPDATE legacy_documents SET platform_id = id;
  CREATE UNIQUE INDEX idx_legacy_documents_platform ON legacy_documents(platform_id);

  ALTER TABLE legacy_defect_lists ADD COLUMN platform_id INTEGER;
  UPDATE legacy_defect_lists SET platform_id = id;
  CREATE UNIQUE INDEX idx_legacy_defect_lists_platform ON legacy_defect_lists(platform_id);

  -- Zeitpunkt der Übernahme: danach ersetzt kein Abgleich mehr die Historie
  ALTER TABLE legacy_sync ADD COLUMN taken_over_at TEXT;

  -- Welche Datensätze der Plattform schon übernommen sind (Meldungen, Aufträge, Benutzer, Dispo)
  CREATE TABLE platform_map (
    kind         TEXT NOT NULL,
    platform_id  TEXT NOT NULL,
    local_id     INTEGER NOT NULL,
    PRIMARY KEY (kind, platform_id)
  );

  CREATE TABLE dispo_requests (
    id              INTEGER PRIMARY KEY,
    vehicle_id      INTEGER NOT NULL REFERENCES vehicles(id),
    created_by      INTEGER NOT NULL REFERENCES users(id),
    created_at      TEXT NOT NULL,
    header_json     TEXT NOT NULL,
    body            TEXT NOT NULL,
    report_ids      TEXT NOT NULL DEFAULT '[]',
    attachment_ids  TEXT NOT NULL DEFAULT '[]',
    duration_days   REAL,
    duration_hours  REAL,
    note            TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'offen'
                    CHECK (status IN ('offen','terminiert','erledigt','zurueckgezogen')),
    updated_at      TEXT NOT NULL
  );
  CREATE INDEX idx_dispo_status ON dispo_requests(status, created_at);
  CREATE INDEX idx_dispo_vehicle ON dispo_requests(vehicle_id);

  CREATE TABLE appointments (
    id          INTEGER PRIMARY KEY,
    request_id  INTEGER NOT NULL REFERENCES dispo_requests(id) ON DELETE CASCADE,
    start_date  TEXT NOT NULL,
    end_date    TEXT NOT NULL,
    start_time  TEXT,
    end_time    TEXT,
    note        TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'vorschlag' CHECK (status IN ('vorschlag','bestaetigt','abgelehnt')),
    created_by  INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL,
    decided_by  INTEGER REFERENCES users(id),
    decided_at  TEXT
  );
  CREATE INDEX idx_appointments_request ON appointments(request_id);
  CREATE INDEX idx_appointments_dates ON appointments(start_date, end_date);
  `,
  },
  // v5: Posteingang je Benutzer (Briefkasten oben rechts): neue Meldungen, Aufträge, Zuweisungen, Dispo-Termine
  `
  CREATE TABLE messages (
    id          INTEGER PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    route       TEXT,
    created_at  TEXT NOT NULL,
    read_at     TEXT
  );
  CREATE INDEX idx_messages_user ON messages(user_id, created_at DESC);
  CREATE INDEX idx_messages_unread ON messages(user_id) WHERE read_at IS NULL;
  `,
  // v6: Werkstattmeister (Kennzeichnung, mehrere = Meister + Vertretung) ordnen Meldungen den
  // Mechanikern zu; neue Rolle „mechaniker“ (sieht nur eigene Aufträge); gespeicherte Fehleranalyse je Meldung.
  {
    foreignKeysOff: true,
    sql: `
  CREATE TABLE users_new (
    id                    INTEGER PRIMARY KEY,
    username              TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name          TEXT NOT NULL,
    password_hash         TEXT NOT NULL,
    role                  TEXT NOT NULL CHECK (role IN ('fahrer','mechaniker','werkstatt','dispo','admin')),
    active                INTEGER NOT NULL DEFAULT 1,
    must_change_password  INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL,
    email                 TEXT NOT NULL DEFAULT '',
    telegram_chat_id      TEXT,
    is_meister            INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO users_new (id, username, display_name, password_hash, role, active, must_change_password, created_at, updated_at,
                         email, telegram_chat_id)
    SELECT id, username, display_name, password_hash, role, active, must_change_password, created_at, updated_at,
           email, telegram_chat_id FROM users;
  DROP TABLE users;
  ALTER TABLE users_new RENAME TO users;

  CREATE TABLE report_analyses (
    report_id   INTEGER PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
    facts_json  TEXT NOT NULL,
    ai_json     TEXT,
    ai_error    TEXT,
    created_by  INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL
  );
  `,
  },
  // v7: Reparaturhilfe – Erfahrung zu Fehlercodes, erfasst beim Abschluss eines Auftrags
  `
  CREATE TABLE repair_findings (
    id           INTEGER PRIMARY KEY,
    order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    code         TEXT NOT NULL,
    crane_model  TEXT,
    cause        TEXT,
    part         TEXT,
    resolved     INTEGER CHECK (resolved IN (0, 1)),
    created_by   INTEGER NOT NULL REFERENCES users(id),
    created_at   TEXT NOT NULL,
    UNIQUE (order_id, code)
  );
  CREATE INDEX idx_repair_findings_code ON repair_findings(code, crane_model);
  `,
  // v8: Schaltplan-Index (scripts/schaltplan-index.py → npm run schaltplan:import):
  // Kennzeichen, Pins und Leitungen mit Lage je Schaltplanseite – für die Leitungsverfolgung
  // vom Steckerpin im Fehlertext bis zum Bauteil.
  `
  CREATE TABLE kb_schematic_pins (
    id           INTEGER PRIMARY KEY,
    crane_model  TEXT NOT NULL,
    document     TEXT NOT NULL,
    page_no      INTEGER NOT NULL,
    tag          TEXT NOT NULL,
    base         TEXT NOT NULL,
    pin          TEXT NOT NULL,
    x            REAL NOT NULL,
    y            REAL NOT NULL,
    field        TEXT,
    wire         INTEGER,
    signal       TEXT,
    label        TEXT,
    refs         TEXT
  );
  CREATE INDEX idx_schematic_pins_tag ON kb_schematic_pins(crane_model, document, tag, pin);
  CREATE INDEX idx_schematic_pins_base ON kb_schematic_pins(crane_model, document, base, pin);
  CREATE INDEX idx_schematic_pins_wire ON kb_schematic_pins(crane_model, document, page_no, wire);
  CREATE TABLE kb_schematic_wires (
    crane_model  TEXT NOT NULL,
    document     TEXT NOT NULL,
    page_no      INTEGER NOT NULL,
    wire         INTEGER NOT NULL,
    x            REAL NOT NULL,
    y0           REAL NOT NULL,
    y1           REAL NOT NULL,
    PRIMARY KEY (crane_model, document, page_no, wire)
  );
  CREATE TABLE kb_schematic_tags (
    id           INTEGER PRIMARY KEY,
    crane_model  TEXT NOT NULL,
    document     TEXT NOT NULL,
    page_no      INTEGER NOT NULL,
    tag          TEXT NOT NULL,
    x            REAL NOT NULL,
    y            REAL NOT NULL,
    field        TEXT
  );
  CREATE INDEX idx_schematic_tags_page ON kb_schematic_tags(crane_model, document, page_no);
  CREATE INDEX idx_schematic_tags_tag ON kb_schematic_tags(crane_model, document, tag);
  `,
  // v9: Sicherungsbelegung aus dem Schaltplan (Tabelle „Beschreibung – BMK – Wert – Farbe“)
  `
  CREATE TABLE kb_fuse_assignments (
    id           INTEGER PRIMARY KEY,
    crane_model  TEXT NOT NULL,
    document     TEXT NOT NULL,
    page_no      INTEGER NOT NULL,
    fuse         TEXT NOT NULL,
    rating       TEXT,
    colour       TEXT,
    consumer     TEXT NOT NULL
  );
  CREATE INDEX idx_fuse_assignments ON kb_fuse_assignments(crane_model, document);
  `,
  // v10: Prüffristen je Fahrzeug (UVV, Sachverständiger, HU, SP, Tacho, Wartung nach Betriebsstunden)
  // mit Erinnerung (notified_stage: 0 = keine, 1 = „bald fällig“ gemeldet, 2 = „überfällig“ gemeldet)
  // und Nachweis jeder erledigten Prüfung.
  `
  CREATE TABLE inspections (
    id               INTEGER PRIMARY KEY,
    vehicle_id       INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
    kind             TEXT NOT NULL,
    label            TEXT NOT NULL,
    interval_months  INTEGER,
    interval_hours   REAL,
    due_date         TEXT,
    due_hours        REAL,
    last_date        TEXT,
    last_hours       REAL,
    notes            TEXT NOT NULL DEFAULT '',
    notified_stage   INTEGER NOT NULL DEFAULT 0,
    created_by       INTEGER NOT NULL REFERENCES users(id),
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );
  CREATE INDEX idx_inspections_vehicle ON inspections(vehicle_id);
  CREATE INDEX idx_inspections_due ON inspections(due_date);
  CREATE TABLE inspection_log (
    id             INTEGER PRIMARY KEY,
    inspection_id  INTEGER NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
    done_date      TEXT NOT NULL,
    hours          REAL,
    result         TEXT NOT NULL CHECK (result IN ('ok','maengel')),
    note           TEXT NOT NULL DEFAULT '',
    created_by     INTEGER NOT NULL REFERENCES users(id),
    created_at     TEXT NOT NULL
  );
  CREATE INDEX idx_inspection_log ON inspection_log(inspection_id, done_date DESC);
  `,
  // v11: Excel-Import der Prüffristen mit Protokoll; undo = JSON mit angelegten IDs und vorherigen Werten (für „Rückgängig“)
  `
  CREATE TABLE inspection_imports (
    id             INTEGER PRIMARY KEY,
    file_name      TEXT NOT NULL,
    sheet          TEXT NOT NULL DEFAULT '',
    created_count  INTEGER NOT NULL,
    updated_count  INTEGER NOT NULL,
    undo           TEXT NOT NULL,
    created_by     INTEGER NOT NULL REFERENCES users(id),
    created_at     TEXT NOT NULL,
    undone_at      TEXT,
    undone_by      INTEGER REFERENCES users(id)
  );
  `,
  // v12: Rolle „Werkstattleiter“ ersetzt den Haken „Werkstattmeister / Vertretung“ (users.is_meister entfällt);
  // Rechte-Matrix: Abweichungen von der Voreinstellung je Rolle und Recht (allowed 0/1).
  {
    foreignKeysOff: true,
    sql: `
  CREATE TABLE users_new (
    id                    INTEGER PRIMARY KEY,
    username              TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name          TEXT NOT NULL,
    password_hash         TEXT NOT NULL,
    role                  TEXT NOT NULL CHECK (role IN ('fahrer','mechaniker','werkstatt','werkstattleiter','dispo','admin')),
    active                INTEGER NOT NULL DEFAULT 1,
    must_change_password  INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL,
    email                 TEXT NOT NULL DEFAULT '',
    telegram_chat_id      TEXT
  );
  INSERT INTO users_new (id, username, display_name, password_hash, role, active, must_change_password, created_at, updated_at,
                         email, telegram_chat_id)
    SELECT id, username, display_name, password_hash,
           CASE WHEN role = 'werkstatt' AND is_meister = 1 THEN 'werkstattleiter' ELSE role END,
           active, must_change_password, created_at, updated_at, email, telegram_chat_id FROM users;
  DROP TABLE users;
  ALTER TABLE users_new RENAME TO users;

  CREATE TABLE role_permissions (
    role        TEXT NOT NULL,
    perm        TEXT NOT NULL,
    allowed     INTEGER NOT NULL CHECK (allowed IN (0, 1)),
    updated_by  INTEGER REFERENCES users(id),
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (role, perm)
  );
  `,
  },
  // v13: Melden ohne Anmeldung (QR-Code am Fahrzeug): Name und Telefon des Meldenden an der Meldung;
  // Meldender ist das Systemkonto „qr-meldung“ (nicht anmeldbar).
  `
  ALTER TABLE reports ADD COLUMN guest_name TEXT NOT NULL DEFAULT '';
  ALTER TABLE reports ADD COLUMN guest_phone TEXT NOT NULL DEFAULT '';
  INSERT OR IGNORE INTO users (username, display_name, password_hash, role, active, must_change_password, created_at, updated_at)
    VALUES ('qr-meldung', 'Meldung ohne Anmeldung', '!', 'fahrer', 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ'), strftime('%Y-%m-%dT%H:%M:%fZ'));
  `,
  // v14: Neue Fahrzeuge einlesen – Job je Fahrzeug mit Unterlagen-Checkliste, Aufbereitung im Hintergrund.
  // kb_model: Wissensmodell fest zugeordnet (sonst aus der Bezeichnung erkannt). source: Herkunft
  // eingelesener Fehlercodes/Bauteile (NULL = aus der Werkstatt-Plattform übernommen).
  `
  ALTER TABLE vehicles ADD COLUMN kb_model TEXT NOT NULL DEFAULT '';
  ALTER TABLE kb_error_codes ADD COLUMN source TEXT;
  ALTER TABLE kb_components ADD COLUMN source TEXT;
  CREATE INDEX idx_kb_errors_source ON kb_error_codes(crane_model, source);
  CREATE INDEX idx_kb_components_source ON kb_components(crane_model, source);

  CREATE TABLE onboarding_jobs (
    id            INTEGER PRIMARY KEY,
    vehicle_id    INTEGER NOT NULL UNIQUE REFERENCES vehicles(id) ON DELETE CASCADE,
    model         TEXT NOT NULL DEFAULT '',
    created_by    INTEGER REFERENCES users(id),
    created_at    TEXT NOT NULL,
    completed_at  TEXT,
    reminded_at   TEXT
  );
  CREATE TABLE onboarding_docs (
    id           INTEGER PRIMARY KEY,
    job_id       INTEGER NOT NULL REFERENCES onboarding_jobs(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    required     INTEGER NOT NULL DEFAULT 1,
    status       TEXT NOT NULL DEFAULT 'offen'
                 CHECK (status IN ('offen','wartet','laeuft','fertig','uebernommen','entfaellt','fehler')),
    document     TEXT,
    file_name    TEXT,
    stored_path  TEXT,
    size         INTEGER,
    note         TEXT NOT NULL DEFAULT '',
    result_json  TEXT,
    error        TEXT,
    updated_by   INTEGER REFERENCES users(id),
    updated_at   TEXT NOT NULL,
    UNIQUE (job_id, kind)
  );
  CREATE INDEX idx_onboarding_docs_status ON onboarding_docs(status);
  `,
  // v15: ID-Nr. darf erneut vergeben werden, wenn das alte Fahrzeug inaktiv ist (und die FIN eine andere) –
  // eindeutig ist sie nur noch unter den aktiven Fahrzeugen. file_key: fester Schlüssel der Fahrzeugakte
  // (Historie, Datenblätter, Dokumente, Mängellisten = Spalte vehicle_number dort). Bisher = Nummer; ein
  // Fahrzeug mit wiederverwendeter Nummer bekommt einen eigenen, damit es die Akte des alten nicht erbt.
  {
    foreignKeysOff: true,
    sql: `
  CREATE TABLE vehicles_new (
    id          INTEGER PRIMARY KEY,
    number      TEXT NOT NULL COLLATE NOCASE,
    name        TEXT NOT NULL,
    plate       TEXT NOT NULL DEFAULT '',
    type        TEXT NOT NULL CHECK (type IN ('kran','lkw','pkw','anhaenger')),
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    vin         TEXT NOT NULL DEFAULT '',
    year_built  INTEGER,
    location    TEXT NOT NULL DEFAULT '',
    notes       TEXT NOT NULL DEFAULT '',
    kb_model    TEXT NOT NULL DEFAULT '',
    file_key    TEXT COLLATE NOCASE
  );
  INSERT INTO vehicles_new (id, number, name, plate, type, active, created_at, updated_at, vin, year_built, location, notes, kb_model, file_key)
    SELECT id, number, name, plate, type, active, created_at, updated_at, vin, year_built, location, notes, kb_model, number FROM vehicles;
  DROP TABLE vehicles;
  ALTER TABLE vehicles_new RENAME TO vehicles;
  CREATE UNIQUE INDEX idx_vehicles_number_active ON vehicles(number COLLATE NOCASE) WHERE active = 1;
  CREATE UNIQUE INDEX idx_vehicles_file_key ON vehicles(file_key COLLATE NOCASE);
  CREATE INDEX idx_vehicles_number ON vehicles(number COLLATE NOCASE);
  -- Aktenschlüssel automatisch: die Nummer, ist sie als Schlüssel schon belegt, Nummer~id
  CREATE TRIGGER vehicles_file_key AFTER INSERT ON vehicles WHEN NEW.file_key IS NULL
  BEGIN
    UPDATE vehicles SET file_key = CASE
      WHEN EXISTS (SELECT 1 FROM vehicles WHERE file_key = NEW.number AND id <> NEW.id) THEN NEW.number || '~' || NEW.id
      ELSE NEW.number END
    WHERE id = NEW.id;
  END;
  `,
  },

  // Fehlerfälle aus Einsatzberichten des Kranherstellers (Grove): Code/Bauteil → Problem und Lösung
  `
  CREATE TABLE kb_service_cases (
    id             INTEGER PRIMARY KEY,
    vehicle_number TEXT,
    crane_model    TEXT NOT NULL DEFAULT '',
    date           TEXT,
    report_no      TEXT,
    codes          TEXT NOT NULL DEFAULT ' ',
    bmks           TEXT NOT NULL DEFAULT ' ',
    problem        TEXT NOT NULL DEFAULT '',
    solution       TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX idx_kb_service_cases_vehicle ON kb_service_cases(vehicle_number);
  CREATE INDEX idx_kb_schematic_pins_signal ON kb_schematic_pins(crane_model, document, signal);
  `,

  // Geschätzte Reparaturdauer am Auftrag (Tage, bei Bedarf Stunden) – für Kalender und Mängelbericht an die Dispo
  `
  ALTER TABLE orders ADD COLUMN duration_days REAL;
  ALTER TABLE orders ADD COLUMN duration_hours REAL;
  `,

  // Reparaturhilfe: geführte Prüfschritte, Bewertung der Leitungswege, gemerkte Ersatzteile
  `
  CREATE TABLE order_checks (
    order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    code        TEXT NOT NULL,
    step        TEXT NOT NULL,
    result      TEXT NOT NULL CHECK (result IN ('ok', 'nok', 'uebersprungen')),
    note        TEXT,
    user_id     INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL,
    PRIMARY KEY (order_id, code, step)
  );
  CREATE TABLE kb_confirmations (
    crane_model TEXT NOT NULL,
    document    TEXT NOT NULL,
    point       TEXT NOT NULL,
    vote        TEXT NOT NULL CHECK (vote IN ('stimmt', 'falsch')),
    note        TEXT,
    user_id     INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL,
    PRIMARY KEY (crane_model, document, point, user_id)
  );
  CREATE TABLE part_links (
    vehicle_id  INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
    bmk         TEXT NOT NULL,
    article_no  TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    page_id     INTEGER,
    user_id     INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL,
    PRIMARY KEY (vehicle_id, bmk)
  );
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function migrate(db, target = MIGRATIONS.length) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  let row = db.prepare('SELECT version FROM schema_version').get();
  if (!row) {
    db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
    row = { version: 0 };
  }
  if (row.version > MIGRATIONS.length) {
    throw new Error(`Datenbank hat Schema-Version ${row.version}, diese Programmversion kennt nur ${MIGRATIONS.length}. Bitte neuere Version installieren.`);
  }
  for (let v = row.version; v < target; v++) {
    const m = typeof MIGRATIONS[v] === 'string' ? { sql: MIGRATIONS[v] } : MIGRATIONS[v];
    const fkWasOn = db.pragma('foreign_keys', { simple: true }) === 1;
    if (m.foreignKeysOff) db.pragma('foreign_keys = OFF'); // geht nur außerhalb einer Transaktion
    try {
      db.transaction(() => {
        db.exec(m.sql);
        if (m.foreignKeysOff) {
          const broken = db.pragma('foreign_key_check');
          if (broken.length) throw new Error(`Migration ${v + 1}: Fremdschlüssel verletzt (${JSON.stringify(broken[0])}).`);
        }
        db.prepare('UPDATE schema_version SET version = ?').run(v + 1);
      })();
    } finally {
      if (m.foreignKeysOff && fkWasOn) db.pragma('foreign_keys = ON');
    }
  }
  return MIGRATIONS.length;
}

export function openDb(file) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}
