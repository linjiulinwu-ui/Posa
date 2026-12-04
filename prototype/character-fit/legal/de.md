<!-- doc: privacy -->
# Posa Datenschutzerklärung

Version: 2026-11-22. Gilt für Posa 2.84 (Android und Desktop). Status: Entwurf, rechtliche Prüfung ausstehend.

Diese Erklärung beschreibt, welche Daten Posa erhebt, wo sie gespeichert werden, wer sie erhält, wie lange sie bleiben und wie Sie sie steuern und löschen.
**Posa arbeitet mit einem eigenen API-Schlüssel: Die KI kommt vom Anbieter, den Sie in den Einstellungen wählen. Posa erhält Ihren Schlüssel nie und speichert Ihre Unterhaltungen nicht auf eigenen Servern.**

## 1. Welche Daten wir erheben

| Information | Speicherort | Wann |
|---|---|---|
| Ihre Pose-Beschreibungen und die Antworten der KI | **Nur im Gerätespeicher**; beim Schließen der Seite weg | In jedem Gespräch |
| Die letzten Kontextumschläge | Gerätespeicher (werden mit der Anfrage an das Modell geschickt) | In jedem Gespräch |
| Gespeicherte Posen (Skelett-Snapshot und Vorschaubild) | localStorage des Geräts (posa.fit.static-poses.v1, bis zu 300) | Beim Speichern |
| KI-Gedächtnis und Identität | localStorage des Geräts (posa.memory.v1 bis 200 / posa.identity.v1) | Wenn die KI eine Vorliefer merkt |
| Oberflächen-Einstellungen (Sprache, Berechtigungsstufe, Websuche, Modell, Leerlaufstil, Figur) | localStorage des Geräts | Beim Ändern der Einstellungen |
| Ansichts-Zoom | sessionStorage des Geräts (posa.zoom.stage-scale) | Beim Zoomen |
| Importierte 3D-Modelle | IndexedDB des Geräts (posa.local-characters) | Beim Importieren einer GLB |
| Von der KI selbst geschriebene Dateien | IndexedDB des Geräts (posa-agent-fs) | Wenn die KI ein Dateiwerkzeug nutzt |
| Testaufzeichnungen (**nur wenn Sie „Testdaten aufzeichnen“ aktivieren**) | localStorage des Geräts (posa.test-records.v1, Größe begrenzt) und IndexedDB (posa-feedback-v3) | Nach dem Aktivieren |
| API-Schlüssel | Desktop: ~/.posa/agent-keys.json (AES-256-GCM, Hauptschlüssel durch Windows-DPAPI geschützt). Android: app-privater Speicher (Schlüssel im System-Keystore) | Beim Speichern des Schlüssels |

> **Wichtig**: Der API-Schlüssel gelangt weder in den Browser noch in localStorage noch in die App und wird nie mit der App ausgeliefert.

## 2. Was Ihr Gerät verlässt und wer es bekommt

Ihr Browser **kommuniziert ausschließlich mit dem lokalen Proxy auf 127.0.0.1**; alle externen Übertragungen leitet dieser lokale Dienst weiter. Der Browser verbindet sich nie direkt mit einer externen Domain.

| Empfänger | Gesendeter Inhalt | Zweck | Wann |
|---|---|---|---|
| Der in den Einstellungen gewählte KI-Anbieter (DeepSeek, OpenAI, Anthropic, Gemini, xAI, Qwen, Kimi, minimax, Zhipu GLM, Mistral, Groq, OpenRouter u. a.) | Ihre Pose-Beschreibungen, der jüngste Kontext, aktuelle Gelenkwinkel, Pose-Kandidaten, Ihre gespeicherten Posen und das KI-Gedächtnis | Ihre Absicht verstehen und einen ausführbaren Plan liefern | Nach Ihrer Zustimmung, bei jedem KI-Zug |
| Derselbe Anbieter (Sichtprüfung) | **Screenshots der Figur** | Die KI soll vor dem Urteilen hinsehen | Wenn „Screenshots der Figur zur Sichtprüfung erlauben“ aktiv ist |
| Derselbe Anbieter (wenn Sie ein Foto anhängen) | **Das von Ihnen angehängte Foto** | Aus einem Referenzfoto brauchbare Pose-Informationen gewinnen | Wenn Sie im Chat ein Foto anhängen |
| DeepSeek (Websuche und Seitenabruf) | Der Suchbegriff (bis zu 128 Zeichen) und die abzurufende URL | Öffentliche Seiten suchen und eine Seite lesen | Bei Websuche „automatisch“ oder nach Ihrer Bestätigung |
| Modellkatalog-Endpunkte der Anbieter | Nur der API-Schlüssel | Verfügbare Modelle ermitteln | Beim Öffnen der Einstellungen oder beim Anbieterwechsel |
| Anbieter (Schlüssel-Gültigkeitsprobe) | Die feste Zeichenfolge „好“ | Prüfen, ob der Schlüssel gültig oder im Guthaben ist | Beim Speichern des Schlüssels oder beim Öffnen der Einstellungen |

**Vor dem ersten Senden erklärt Posa Empfänger, Inhalt und Zweck getrennt und lässt Sie zustimmen oder ablehnen. Bei Ablehnung wird keine dieser Anfragen gesendet, und die lokale Pose-Bibliothek, Ihre gespeicherten Posen und das Bearbeiten von Posen bleiben nutzbar.**
Sie können Ihre Zustimmung jederzeit unter Einstellungen → Datenschutz widerrufen. Danach wird keine dieser Anfragen gesendet.

## 3. Speicherdauer

- **Daten auf dem Gerät**: bleiben erhalten, bis Sie sie löschen. Gespeicherte Posen sind auf 300 begrenzt, das KI-Gedächtnis auf 200, Testaufzeichnungen haben Größenlimits; **Testereignisse in IndexedDB laufen derzeit nicht automatisch ab** (zu prüfen: Ein-Klick-Löschung und Speicherdauer ergänzen).
- **An Anbieter gesendete Daten**: Aufbewahrung und mögliche Trainingsnutzung richten sich nach **der Richtlinie des jeweiligen Anbieters**. Posa sagt dazu nichts zu und hat keine schriftliche Bestätigung (zu prüfen: je Anbieter bestätigen und hier auflisten).
- **Websuche**: Suchbegriff und URL gehen an die Such- und Abrufdienste von DeepSeek, mit demselben Vorbehalt (zu prüfen).

## 4. Ihre Wahl

| Was Sie möchten | Wo |
|---|---|
| Keine Screenshots der Figur senden | Einstellungen → Modelle & Dienste → „Screenshots der Figur zur Sichtprüfung erlauben“ ausschalten |
| Websuche komplett abschalten | Einstellungen → Modelle & Dienste → Websuche → Aus |
| Zustimmung widerrufen | Einstellungen → Datenschutz → Zustimmung widerrufen |
| KI-Gedächtnis löschen | Einstellungen → Datenschutz → KI-Gedächtnis löschen |
| Alle lokalen Daten löschen | Einstellungen → Datenschutz → Alle Gerätedaten löschen |
| Eine gespeicherte Pose löschen | Im Bereich der gespeicherten Posen löschen (mit Rückgängig) |
| API-Schlüssel löschen | Einstellungen → Modelle & Dienste → Schlüssel löschen |
| Die App ohne KI nutzen | Einfach nicht zustimmen; Fotobibliothek, gespeicherte Posen, Bearbeiten und PNG-Export funktionieren offline |

## 5. Minderjährige

Das Produkt richtet sich an Erwachsene, und wir erheben wissentlich keine personenbezogenen Daten von Minderjährigen.
(Zu prüfen: Altersgrenze je Region, Einwilligungs流程 der Sorgeberechtigten und Altersnachweis.)

## 6. Änderungen und Kontakt

Bei Änderungen dieser Erklärung wird das Gültigkeitsdatum in der App unter Einstellungen → Datenschutz angezeigt.
(Zu prüfen: vollständige Firmierung, Kontaktadresse, regionale Kontaktmöglichkeiten und Benennung eines Datenschutzbeauftragten.)

<!-- doc: terms -->
# Posa Nutzungsbedingungen

Version: 2026-11-22. Gilt für Posa 2.84. Status: Entwurf, rechtliche Prüfung ausstehend.

## 1. Wichtiger Hinweis

**Erzeugte Posen sind nur eine fotografische Referenz; passen Sie sie an Ihren körperlichen Zustand und die Aufnahmesituation an.**

Posa liefert **Körperhaltungs-Parameter und Vorschläge**, keine medizinische, rehabilitations- oder Trainingsberatung.
Beurteilen und passen Sie jede Pose immer an Ihre Gesundheit, Ihre Müdigkeit, den Ort und das Licht an;
brechen Sie sofort ab, wenn Unbehagen, Schmerzen oder ein Gleichgewichtsverlust auftreten, und folgen Sie zuerst dem Rat von Arzt, Trainer oder anwesendem Personal.
Sie tragen die Folgen, wenn Sie einen Vorschlag exakt übernehmen.

## 2. Der Dienst

Posa ist ein KI-Pose-Werkzeug mit digitalem Körper: Sie beschreiben die gewünschte Pose in Alltagssprache, die KI erzeugt ausführbare Gelenkparameter, und die App rendert eine Vorschau der Figur auf Ihrem Gerät.
Die aktuelle Version umfasst eine Fotopose-Bibliothek (500 gängige Posen in 10 Kategorien), Speichern und Wiederherstellen von Posen, Posenbearbeitung, PNG-Export sowie optionale Websuche und Referenzfoto-Auswertung.

## 3. Konto und Gerät

Posa nutzt die KI derzeit **mit Ihrem eigenen API-Schlüssel**: Sie tragen einen Schlüssel eines Anbieters ein, der lokale Dienst verschlüsselt und speichert ihn; er gelangt weder in den Browser noch in die App.
Kosten und Pflichten aus der Nutzung Ihres Schlüssels richten sich nach Ihrem Vertrag mit diesem Anbieter.
(Zu prüfen: Erforderlichkeit eines Kontosystems, kostenpflichtige Pläne, Regeln für Konten Minderjähriger.)

## 4. Ihre Inhalte und Rechte

- Ihr Text, Ihre Fotos und Ihre gespeicherten Posen sind **Ihre Inhalte**.
- Sie gewähren Posa nur das, was **zur Erbringung der gewünschten Funktion nötig ist** (etwa Ihren Text und Ihre Gelenkparameter an den von Ihnen gewählten Modellanbieter zu senden, damit er einen Vorschlag erzeugt).
- Posa nutzt Ihre Inhalte nicht für Werbung, Profiling oder Weiterverkauf an Dritte und überträgt sie nicht über die in der Datenschutzerklärung genannten Ziele hinaus.
- Sie können gespeicherte Posen löschen, das Gedächtnis leeren und Ihre Zustimmung jederzeit widerrufen.

## 5. Verfügbarkeit und Änderungen

Posa wird «nach bestem Bemühen» bereitgestellt; ein unterbrechungsfreier Betrieb oder die Eignung für ein bestimmtes Motiv wird nicht zugesichert.
KI-erzeugte Haltungsparameter können ungenau sein und müssen von Ihnen geprüft werden.
Wir können Funktionen, Modellunterstützung oder Standardeinstellungen aktualisieren; ändert sich die Datenbehandlung, wird die Erklärung aktualisiert und das Gültigkeitsdatum in der App angezeigt.

## 6. Haftungsausschluss

Soweit gesetzlich zulässig, haften Posa und seine Mitwirkenden für keine direkten oder indirekten Schäden aus der Nutzung.
Nothing here excludes rights that local consumer law grants you.

## 7. Anwendbares Recht und Kontakt

(Zu prüfen: vollständige Firmierung, Sitz, anwendbares Recht und Gerichtsstand, Streitbeilegung, Kontaktadresse und Mitteilungsweg für Änderungen.)
