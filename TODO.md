# Offene Punkte

Stand: 02.12.2026

- [ ] **KI-Reparaturvorschlag einschalten:** Anthropic-API-Schlüssel anlegen (https://platform.claude.com, mit Guthaben oder Ausgabenlimit).
      Dann `ANTHROPIC_API_KEY=sk-ant-…` in `.env` eintragen und `sudo werkstatt-ctl app-restart` ausführen. Danach den Vorschlag an einem Auftrag testen.
- [ ] **Alte Werkstatt-Plattform abschalten (Root):** Der Container `werkstatt-app-1` läuft noch, ist über kran-support.de aber nicht mehr erreichbar.
      Die letzte Übernahme lief am 01.12.2026 um 12:03 Uhr und hat nichts Neues mehr gefunden.
- [ ] **Werkstattleiter festlegen:** Unter Verwaltung → Benutzer der Person (und ggf. Vertretung) die Rolle „Werkstattleiter“ geben.
      Bis dahin ordnen nur die Admins zu und nur sie erledigen Prüfungen vorzeitig.
- [ ] **Rechte prüfen:** Verwaltung → Rollen & Rechte einmal durchsehen; die Voreinstellung entspricht dem bisherigen Verhalten.
- [ ] **Weitere Mechaniker anlegen:** Fabian Overbeck (f.overbeck) und Marco Schneiders (m.schneiders) sind angelegt (02.12.2026, Startpasswort, muss bei der ersten Anmeldung geändert werden).
- [ ] **Fahrer informieren:** Melden geht jetzt ohne Konto (QR-Code am Fahrzeug scannen, Namen eintragen). Fahrer-Konten werden nicht mehr gebraucht.
- [ ] **Telegram für weitere Benutzer:** Jede Person schreibt dem Bot @kran_support_bot einmal /start.
      Danach unter Verwaltung → Benutzer → „Chats abrufen“ den Chat verknüpfen.
- [ ] **Prüffristen eintragen:** Vorhandene Excel-Listen unter „Prüffristen“ → „⇪ Excel importieren“ hochladen (Vorschau, dann übernehmen;
      rückgängig über „Letzte Importe“). Einzelne Fristen über „+ Prüffrist“ bzw. in der Fahrzeugakte. Intervalle der Vorlagen bei Bedarf anpassen.
- [ ] **Prüftermine Krefeld – Rest:** 129 Fristen sind importiert (02.12.2026). Fünf Fahrzeuge der Liste fehlen in der App und wurden übersprungen:
      553 (Faymonville-Auflieger, SO-FB 1553), 1435 und 1436 (B.-Hänger), 99999 (Bühne Betrieb), 533 (PKW-Anhänger). Fahrzeuge anlegen, dann die Liste erneut importieren.
      Prüfen: Intervall „UVV durch Sachverständigen“ – App-Vorlage 48 Monate, Excel-Einstellung 12 Monate.
- [ ] **Neue Fahrzeuge einlesen:** Die 5 fehlenden Fahrzeuge der Krefeld-Liste (553, 1435, 1436, 99999, 533) unter Verwaltung → Fahrzeuge anlegen – die App fragt dann nach Schaltplan, BMK, Fehlercodeliste, Anleitungen und Fahrzeugschein. Bestandsfahrzeuge ohne Unterlagen (126, 174, LKW) bei Bedarf über Fahrzeugakte → „Unterlagen einlesen“.
- [x] ~~Test-Meldungen ablehnen~~ – erledigt: alle Test-Meldungen/-Aufträge am 02.12.2026 gelöscht (Sicherung data/vor-reset-meldungen-20261202-1214.db), Testphase mit echten Meldungen läuft.
- [ ] (alt) **Test-Meldungen ablehnen:** Die übernommenen Test-Meldungen am Fahrzeug MUSTER im Werkstatt-Eingang ablehnen.

## Später (geparkt)
- [ ] **3D-Bauteilanzeige / Bauteilfinder** (Idee vom 02.12.2026): Das Bauteil (BMK) soll an der echten Stelle am Kran aufleuchten, mit Zoom.
      Fertige 3D-Daten mit Innenleben gibt es weder frei noch zu kaufen.
      Mögliche Wege:
      1. Bauteilfinder aus den Original-BMK-Listen (CAD-Ansicht und Foto je Bauteil, Positionen auslesbar).
      2. Bei Liebherr bzw. dem Servicepartner nach 3D-Daten zu den eigenen Seriennummern fragen.
      3. Eigene Krane scannen (LiDAR mit iPhone/iPad Pro oder Photogrammetrie) und BMK-Punkte mit einem Editor setzen.

## Erledigt
- [x] **Neue Fahrzeuge einlesen (02.12.2026):** Checkliste je neuem Fahrzeug, Upload mit automatischer Aufbereitung (Schaltplan, BMK, LICCON-Fehlercodes, Texterkennung), tägliche Erinnerung. Werkzeug: `npm run werkzeuge` (.venv).
- [x] Melden ohne Anmeldung: QR scannen → Formular, Name Pflicht, Telefon freiwillig, Begrenzung gegen Missbrauch (02.12.2026)
- [x] Rollen & Rechte: Matrix zum Anhaken, neue Rolle Werkstattleiter statt Meister-Haken (02.12.2026)
- [x] Erledigt-Regeln: vorzeitig nur Werkstattleiter/Admin, neues Prüfdatum Pflicht (02.12.2026)
- [x] Excel-/CSV-Import der Prüffristen für Werkstatt und Admin, mit Vorschau und Rückgängig (02.12.2026)
- [x] Prüffristen mit Ampel, Nachweisen und Erinnerung (02.12.2026)
- [x] Konten zusammengeführt: admin → c.dams, adming → g.machuletz (Anmeldung mit neuem Benutzernamen, bisheriges Melder-Passwort)
- [x] kran-support.de zeigt den Mängelmelder, Systemdienst `maengelmelder.service`, BASE_URL gesetzt (Root)
- [x] Telegram-Token hinterlegt und geprüft
- [x] Demo-Fahrzeuge K-07, K-12, L-04, L-11 und P-02 deaktiviert
- [x] Automatischer Start nach Neustart (übernimmt der Systemdienst, kein crontab nötig)
