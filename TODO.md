# Offene Punkte

Stand: 01.12.2026

- [ ] **KI-Reparaturvorschlag einschalten:** Anthropic-API-Schlüssel anlegen (https://platform.claude.com, mit Guthaben oder Ausgabenlimit).
      Dann `ANTHROPIC_API_KEY=sk-ant-…` in `.env` eintragen und `sudo werkstatt-ctl app-restart` ausführen. Danach den Vorschlag an einem Auftrag testen.
- [ ] **Alte Werkstatt-Plattform abschalten (Root):** Der Container `werkstatt-app-1` läuft noch, ist über kran-support.de aber nicht mehr erreichbar.
      Die letzte Übernahme lief am 01.12.2026 um 12:03 Uhr und hat nichts Neues mehr gefunden.
- [ ] **Werkstattmeister und Vertretung festlegen:** Unter Verwaltung → Benutzer bei den Personen (Rolle Werkstatt) den Haken
      „Werkstattmeister / Vertretung“ setzen. Bis dahin ordnen nur die Admins zu.
- [ ] **Mechaniker anlegen:** Für jeden Mechaniker ein Konto mit der Rolle „Mechaniker“ anlegen.
- [ ] **Telegram für weitere Benutzer:** Jede Person schreibt dem Bot @kran_support_bot einmal /start.
      Danach unter Verwaltung → Benutzer → „Chats abrufen“ den Chat verknüpfen.
- [ ] **Prüffristen eintragen:** Unter „Prüffristen“ → „+ Prüffrist“ bzw. in der Fahrzeugakte je Fahrzeug UVV, Sachverständigenprüfung,
      HU, SP und Tacho mit dem Datum der Plakette bzw. aus dem Prüfbuch erfassen. Intervalle der Vorlagen bei Bedarf anpassen.
- [ ] **Test-Meldungen ablehnen:** Die übernommenen Test-Meldungen am Fahrzeug MUSTER im Werkstatt-Eingang ablehnen.

## Später (geparkt)
- [ ] **3D-Bauteilanzeige / Bauteilfinder** (Idee vom 02.12.2026): Das Bauteil (BMK) soll an der echten Stelle am Kran aufleuchten, mit Zoom.
      Fertige 3D-Daten mit Innenleben gibt es weder frei noch zu kaufen.
      Mögliche Wege:
      1. Bauteilfinder aus den Original-BMK-Listen (CAD-Ansicht und Foto je Bauteil, Positionen auslesbar).
      2. Bei Liebherr bzw. dem Servicepartner nach 3D-Daten zu den eigenen Seriennummern fragen.
      3. Eigene Krane scannen (LiDAR mit iPhone/iPad Pro oder Photogrammetrie) und BMK-Punkte mit einem Editor setzen.

## Erledigt
- [x] Prüffristen mit Ampel, Nachweisen und Erinnerung (02.12.2026)
- [x] Konten zusammengeführt: admin → c.dams, adming → g.machuletz (Anmeldung mit neuem Benutzernamen, bisheriges Melder-Passwort)
- [x] kran-support.de zeigt den Mängelmelder, Systemdienst `maengelmelder.service`, BASE_URL gesetzt (Root)
- [x] Telegram-Token hinterlegt und geprüft
- [x] Demo-Fahrzeuge K-07, K-12, L-04, L-11 und P-02 deaktiviert
- [x] Automatischer Start nach Neustart (übernimmt der Systemdienst, kein crontab nötig)
