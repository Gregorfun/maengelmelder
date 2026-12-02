// Sprachen der Melde-Seite (Fahrer, auch ohne Anmeldung): Deutsch, Englisch, Türkisch, Polnisch.
// Die Wahl merkt sich das Handy (localStorage). Die Werkstatt-Oberfläche bleibt deutsch.
import { store } from './util.js';

export const LANGS = [
  { key: 'de', label: 'Deutsch', flag: '🇩🇪' },
  { key: 'en', label: 'English', flag: '🇬🇧' },
  { key: 'tr', label: 'Türkçe', flag: '🇹🇷' },
  { key: 'pl', label: 'Polski', flag: '🇵🇱' },
];
const KEYS = LANGS.map((l) => l.key);

/** Gewählte Sprache; ohne Wahl Deutsch (Firmensprache), auch wenn das Handy anders eingestellt ist. */
export function getLang() {
  const l = store.get('mm_lang', 'de');
  return KEYS.includes(l) ? l : 'de';
}
export function setLang(l) {
  store.set('mm_lang', KEYS.includes(l) ? l : 'de');
}

// [de, en, tr, pl]
const T = {
  title: ['Mangel melden', 'Report a defect', 'Arıza bildir', 'Zgłoś usterkę'],
  lang: ['Sprache', 'Language', 'Dil', 'Język'],
  guest_note: ['Ohne Anmeldung', 'Without login', 'Giriş yapmadan', 'Bez logowania'],
  login: ['Anmelden', 'Log in', 'Giriş yap', 'Zaloguj się'],
  login_hint: ['(Werkstatt, Dispo, Verwaltung)', '(workshop, dispatch, office)', '(atölye, sevkiyat, yönetim)', '(warsztat, dyspozycja, biuro)'],
  who: ['Wer meldet?', 'Who is reporting?', 'Kim bildiriyor?', 'Kto zgłasza?'],
  name: ['Ihr Name *', 'Your name *', 'Adınız soyadınız *', 'Imię i nazwisko *'],
  name_ph: ['Vor- und Nachname', 'First and last name', 'Ad ve soyad', 'Imię i nazwisko'],
  phone: ['Telefon für Rückfragen', 'Phone number for questions', 'Sorular için telefon', 'Telefon do kontaktu'],
  optional: ['freiwillig', 'optional', 'isteğe bağlı', 'opcjonalnie'],
  s_vehicle: ['Fahrzeug', 'Vehicle', 'Araç', 'Pojazd'],
  s_areas: ['Betroffene Bereiche', 'Affected areas', 'Arızalı bölümler', 'Obszary usterki'],
  multi: ['(Mehrfachauswahl)', '(select one or more)', '(birden fazla seçilebilir)', '(można wybrać kilka)'],
  s_ready: ['Einsatzbereitschaft', 'Operational status', 'Kullanım durumu', 'Gotowość do pracy'],
  only_ws: ['nur Werkstatt', 'workshop only', 'sadece atölye', 'tylko warsztat'],
  locked_desc: ['Setzt die Werkstatt nach Prüfung. Bei Gefahr sofort die Werkstatt anrufen.',
    'Set by the workshop after inspection. If there is any danger, call the workshop immediately.',
    'Atölye kontrolden sonra belirler. Tehlike varsa hemen atölyeyi arayın.',
    'Ustala warsztat po sprawdzeniu. W razie zagrożenia natychmiast zadzwoń do warsztatu.'],
  s_desc: ['Beschreibung', 'Description', 'Açıklama', 'Opis'],
  desc_ph: ['Was ist passiert? Was fällt auf? Seit wann?', 'What happened? What did you notice? Since when?',
    'Ne oldu? Ne dikkatinizi çekti? Ne zamandan beri?', 'Co się stało? Co zauważyłeś? Od kiedy?'],
  s_media: ['Fotos / Videos', 'Photos / videos', 'Fotoğraflar / videolar', 'Zdjęcia / filmy'],
  max_n: ['max. {n}', 'max. {n}', 'en fazla {n}', 'maks. {n}'],
  take_photo: ['Foto aufnehmen', 'Take photo', 'Fotoğraf çek', 'Zrób zdjęcie'],
  choose_file: ['Datei wählen', 'Choose file', 'Dosya seç', 'Wybierz plik'],
  media_hint: ['Bilder und Videos, höchstens {mb} MB je Datei. Fotos werden vor dem Senden verkleinert.',
    'Images and videos, max. {mb} MB per file. Photos are made smaller before sending.',
    'Resim ve videolar, dosya başına en fazla {mb} MB. Fotoğraflar gönderilmeden önce küçültülür.',
    'Zdjęcia i filmy, maks. {mb} MB na plik. Zdjęcia są zmniejszane przed wysłaniem.'],
  s_km: ['Kilometerstand / Betriebsstunden', 'Mileage / operating hours', 'Kilometre / çalışma saati', 'Przebieg / motogodziny'],
  km: ['km-Stand', 'Mileage (km)', 'Kilometre', 'Przebieg (km)'],
  hours: ['Betriebsstunden', 'Operating hours', 'Çalışma saati', 'Motogodziny'],
  eg: ['z. B.', 'e.g.', 'örn.', 'np.'],
  s_loc: ['Standort', 'Location', 'Konum', 'Lokalizacja'],
  loc_ph: ['z. B. Baustelle Hafenstraße, Betriebshof', 'e.g. construction site Hafenstraße, depot',
    'örn. Hafenstraße şantiyesi, işletme sahası', 'np. budowa Hafenstraße, baza'],
  geo_btn: ['Aktuellen Standort übernehmen', 'Use current location', 'Mevcut konumu kullan', 'Użyj bieżącej lokalizacji'],
  send: ['Meldung senden', 'Send report', 'Bildirimi gönder', 'Wyślij zgłoszenie'],
  change: ['Ändern', 'Change', 'Değiştir', 'Zmień'],
  scan_btn: ['QR-Code am Fahrzeug scannen', 'Scan QR code on the vehicle', 'Araçtaki QR kodu tara', 'Zeskanuj kod QR na pojeździe'],
  or: ['oder', 'or', 'veya', 'lub'],
  plate_label: ['Kennzeichen oder ID-Nr. eingeben', 'Enter licence plate or ID no.', 'Plaka veya ID no. girin', 'Wpisz nr rejestracyjny lub nr ID'],
  apply: ['Übernehmen', 'Apply', 'Uygula', 'Zatwierdź'],
  pick_hint: ['Die Fahrzeugauswahl erfolgt nur über den QR-Code, das Kennzeichen oder die ID-Nr. des Fahrzeugs.',
    'The vehicle is selected only via its QR code, licence plate or ID number.',
    'Araç yalnızca QR kod, plaka veya ID numarası ile seçilir.',
    'Pojazd wybiera się tylko przez kod QR, numer rejestracyjny lub numer ID.'],
  shrinking: ['verkleinere …', 'resizing …', 'küçültülüyor …', 'zmniejszanie …'],
  remove_file: ['Datei entfernen', 'Remove file', 'Dosyayı kaldır', 'Usuń plik'],
  err_max_files: ['Höchstens {n} Dateien pro Meldung.', 'At most {n} files per report.', 'Bildirim başına en fazla {n} dosya.', 'Maksymalnie {n} plików na zgłoszenie.'],
  err_not_media: ['„{name}“ ist kein Bild oder Video.', '"{name}" is not an image or video.', '"{name}" bir resim veya video değil.', '„{name}” nie jest zdjęciem ani filmem.'],
  err_too_big: ['„{name}“ ist zu groß ({size}, max. {mb} MB).', '"{name}" is too large ({size}, max. {mb} MB).',
    '"{name}" çok büyük ({size}, en fazla {mb} MB).', '„{name}” jest za duży ({size}, maks. {mb} MB).'],
  err_name: ['Bitte Ihren Namen angeben – die Werkstatt muss wissen, wer gemeldet hat.',
    'Please enter your name – the workshop needs to know who reported the defect.',
    'Lütfen adınızı girin – atölyenin bildirimi kimin yaptığını bilmesi gerekiyor.',
    'Podaj imię i nazwisko – warsztat musi wiedzieć, kto zgłosił usterkę.'],
  err_vehicle: ['Bitte zuerst das Fahrzeug auswählen.', 'Please select the vehicle first.', 'Lütfen önce aracı seçin.', 'Najpierw wybierz pojazd.'],
  err_areas: ['Bitte mindestens einen betroffenen Bereich auswählen.', 'Please select at least one affected area.',
    'Lütfen en az bir bölüm seçin.', 'Wybierz co najmniej jeden obszar.'],
  err_ready: ['Bitte die Einsatzbereitschaft angeben.', 'Please select the operational status.', 'Lütfen kullanım durumunu seçin.', 'Wybierz gotowość do pracy.'],
  err_desc: ['Bitte den Mangel kurz beschreiben.', 'Please describe the defect briefly.', 'Lütfen arızayı kısaca açıklayın.', 'Krótko opisz usterkę.'],
  preparing: ['Wird vorbereitet …', 'Preparing …', 'Hazırlanıyor …', 'Przygotowywanie …'],
  sending: ['Wird gesendet …', 'Sending …', 'Gönderiliyor …', 'Wysyłanie …'],
  resend: ['Erneut senden', 'Send again', 'Tekrar gönder', 'Wyślij ponownie'],
  sent: ['Ihre Meldung wurde an die Werkstatt gesendet.', 'Your report has been sent to the workshop.',
    'Bildiriminiz atölyeye gönderildi.', 'Twoje zgłoszenie zostało wysłane do warsztatu.'],
  again: ['Weitere Meldung erfassen', 'Report another defect', 'Başka bir arıza bildir', 'Zgłoś kolejną usterkę'],
  note_nr: ['Bitte die Nummer notieren, falls Sie bei der Werkstatt nachfragen.', 'Please note the number in case you contact the workshop.',
    'Atölyeye sormanız gerekirse lütfen bu numarayı not edin.', 'Zanotuj ten numer na wypadek kontaktu z warsztatem.'],
  my_reports: ['Meine Meldungen ansehen', 'View my reports', 'Bildirimlerimi gör', 'Moje zgłoszenia'],
  geo_unsupported: ['Standortbestimmung wird von diesem Gerät nicht unterstützt.', 'This device does not support location.',
    'Bu cihaz konum belirlemeyi desteklemiyor.', 'To urządzenie nie obsługuje lokalizacji.'],
  geo_busy: ['Standort wird ermittelt …', 'Finding location …', 'Konum belirleniyor …', 'Ustalanie lokalizacji …'],
  geo_ok: ['Position erfasst (± {m} m)', 'Position recorded (± {m} m)', 'Konum alındı (± {m} m)', 'Pozycja zapisana (± {m} m)'],
  geo_denied: ['Zugriff auf den Standort wurde verweigert.', 'Access to location was denied.', 'Konum erişimi reddedildi.', 'Odmówiono dostępu do lokalizacji.'],
  geo_fail: ['Standort konnte nicht ermittelt werden.', 'Location could not be determined.', 'Konum belirlenemedi.', 'Nie udało się ustalić lokalizacji.'],
  veh_unknown: ['Fahrzeug „{nr}“ ist nicht bekannt oder nicht aktiv.', 'Vehicle "{nr}" is unknown or not active.',
    '"{nr}" aracı bilinmiyor veya aktif değil.', 'Pojazd „{nr}” jest nieznany lub nieaktywny.'],
  plate_empty: ['Bitte das Kennzeichen oder die ID-Nr. eingeben.', 'Please enter the licence plate or ID no.',
    'Lütfen plakayı veya ID no. girin.', 'Wpisz numer rejestracyjny lub nr ID.'],
  plate_none: ['Kein aktives Fahrzeug mit Kennzeichen oder ID-Nr. „{v}“ gefunden. Bitte vollständig eingeben oder den QR-Code scannen.',
    'No active vehicle with licence plate or ID no. "{v}" found. Please enter it in full or scan the QR code.',
    '"{v}" plaka veya ID no. ile aktif araç bulunamadı. Lütfen tam girin veya QR kodu tarayın.',
    'Nie znaleziono aktywnego pojazdu o numerze „{v}”. Wpisz pełny numer lub zeskanuj kod QR.'],
  // QR-Scan-Dialog
  qr_title: ['Fahrzeug-QR-Code scannen', 'Scan vehicle QR code', 'Araç QR kodunu tara', 'Zeskanuj kod QR pojazdu'],
  qr_live: ['Kamera auf den QR-Aufkleber am Fahrzeug richten.', 'Point the camera at the QR sticker on the vehicle.',
    'Kamerayı araçtaki QR etiketine tutun.', 'Skieruj aparat na naklejkę QR na pojeździe.'],
  qr_photo_hint: ['Foto vom QR-Aufkleber aufnehmen – die Erkennung läuft danach automatisch.', 'Take a photo of the QR sticker – it is recognised automatically.',
    'QR etiketinin fotoğrafını çekin – otomatik olarak tanınır.', 'Zrób zdjęcie naklejki QR – zostanie rozpoznana automatycznie.'],
  qr_photo: ['Foto vom QR-Code', 'Photo of QR code', 'QR kodun fotoğrafı', 'Zdjęcie kodu QR'],
  qr_manual: ['oder Kennzeichen / ID-Nr. eingeben', 'or enter licence plate / ID no.', 'veya plaka / ID no. girin', 'lub wpisz nr rejestracyjny / nr ID'],
  qr_manual_err: ['QR-Code scannen oder Kennzeichen / ID-Nr. eingeben.', 'Scan the QR code or enter licence plate / ID no.',
    'QR kodu tarayın veya plaka / ID no. girin.', 'Zeskanuj kod QR lub wpisz nr rejestracyjny / nr ID.'],
  qr_reading: ['Foto wird ausgewertet …', 'Reading photo …', 'Fotoğraf okunuyor …', 'Odczytywanie zdjęcia …'],
  qr_none: ['Kein QR-Code erkannt. Bitte näher heran und scharf fotografieren – oder Kennzeichen / ID-Nr. eingeben.',
    'No QR code found. Please move closer and take a sharp photo – or enter licence plate / ID no.',
    'QR kod bulunamadı. Lütfen yaklaşıp net bir fotoğraf çekin – veya plaka / ID no. girin.',
    'Nie rozpoznano kodu QR. Podejdź bliżej i zrób ostre zdjęcie – lub wpisz nr rejestracyjny / nr ID.'],
  qr_cam_fail: ['Kamera nicht verfügbar. Bitte „Foto vom QR-Code“ nutzen oder Kennzeichen / ID-Nr. eingeben.',
    'Camera not available. Please use "Photo of QR code" or enter licence plate / ID no.',
    'Kamera kullanılamıyor. Lütfen "QR kodun fotoğrafı"nı kullanın veya plaka / ID no. girin.',
    'Aparat niedostępny. Użyj „Zdjęcie kodu QR” lub wpisz nr rejestracyjny / nr ID.'],
  cancel: ['Abbrechen', 'Cancel', 'İptal', 'Anuluj'],
  close: ['Schließen', 'Close', 'Kapat', 'Zamknij'],
};

const AREA = {
  hydraulik: ['Hydraulik', 'Hydraulics', 'Hidrolik', 'Hydraulika'],
  motor: ['Motor / Antrieb', 'Engine / drive', 'Motor / tahrik', 'Silnik / napęd'],
  bremsen: ['Bremsen', 'Brakes', 'Frenler', 'Hamulce'],
  elektrik: ['Elektrik / Beleuchtung', 'Electrics / lighting', 'Elektrik / aydınlatma', 'Elektryka / oświetlenie'],
  reifen: ['Reifen / Achsen', 'Tyres / axles', 'Lastikler / akslar', 'Opony / osie'],
  kranaufbau: ['Kranaufbau / Ausleger', 'Crane superstructure / boom', 'Vinç üst yapısı / bom', 'Nadwozie dźwigu / wysięgnik'],
  sicherheit: ['Sicherheit (LMB, Abstützung)', 'Safety (load limiter, outriggers)', 'Güvenlik (yük sınırlayıcı, destek ayakları)', 'Bezpieczeństwo (ogranicznik udźwigu, podpory)'],
  karosserie: ['Karosserie / Aufbau', 'Body / bodywork', 'Kaporta / üst yapı', 'Karoseria / zabudowa'],
  sonstiges: ['Sonstiges', 'Other', 'Diğer', 'Inne'],
};
const READY = {
  nicht: [['Nicht einsatzbereit', 'Not operational', 'Kullanıma hazır değil', 'Niezdatny do pracy'],
    ['Fahrzeug darf nicht raus', 'Vehicle must not be used', 'Araç kullanılamaz', 'Pojazd nie może wyjechać']],
  eingeschraenkt: [['Eingeschränkt einsatzbereit', 'Limited use', 'Kısıtlı kullanılabilir', 'Ograniczona gotowość'],
    ['Einsatz nur mit Einschränkung', 'Use only with restrictions', 'Sadece kısıtlamalarla kullanılabilir', 'Praca tylko z ograniczeniami']],
  kann_warten: [['Kann warten', 'Can wait', 'Bekleyebilir', 'Może poczekać'],
    ['Bei nächster Gelegenheit beheben', 'Fix at the next opportunity', 'İlk fırsatta giderilsin', 'Naprawić przy najbliższej okazji']],
};
const TYPE = {
  kran: ['Kran', 'Crane', 'Vinç', 'Dźwig'],
  lkw: ['LKW', 'Truck', 'Kamyon', 'Ciężarówka'],
  pkw: ['PKW', 'Car', 'Otomobil', 'Samochód osobowy'],
  anhaenger: ['Anhänger', 'Trailer', 'Römork', 'Przyczepa'],
};

const idx = (lang) => Math.max(0, KEYS.indexOf(lang));

/** Übersetzer für eine Sprache: t('key', { n: 3 }). Fehlt ein Text, gilt der deutsche. */
export function translator(lang = getLang()) {
  const i = idx(lang);
  const t = (key, vars = {}) => {
    const row = T[key];
    const s = row ? row[i] || row[0] : key;
    return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
  };
  t.lang = KEYS[i];
  t.area = (key, fallback) => AREA[key]?.[i] || fallback || key;
  t.ready = (key, fallback) => READY[key]?.[0][i] || fallback || key;
  t.readyDesc = (key, fallback) => READY[key]?.[1][i] || fallback || '';
  t.type = (key, fallback) => TYPE[key]?.[i] || fallback || key;
  return t;
}
