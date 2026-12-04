<!-- doc: privacy -->
# Informativa sulla privacy di Posa

Versione: 2026-11-22. Si applica a Posa 2.84 (Android e desktop). Stato: bozza, in attesa di revisione legale.

Questa informativa spiega cosa raccoglie Posa, dove lo conserva, chi lo riceve, per quanto tempo lo mantiene e come puoi controllarlo e cancellarlo.
**Posa funziona con la tua chiave: l'IA arriva dal provider che scegli. Posa non riceve mai la tua chiave e non conserva le tue conversazioni sui propri server.**

## 1. Cosa raccogliamo

| Informazione | Dove viene conservata | Quando |
|---|---|---|
|Le tue indicazioni di posa e le risposte dell'IA | **Solo in memoria del dispositivo**; sparisce chiudendo la pagina | A ogni conversazione |
|Gli ultimi turni di contesto | Memoria del dispositivo (inviati con la richiesta al modello) | A ogni conversazione |
|Le pose che salvi (snapshot dello scheletro e anteprima) | localStorage del dispositivo (posa.fit.static-poses.v1, fino a 300) | Quando salvi |
|Memoria e identità dell'IA | localStorage del dispositivo (posa.memory.v1 fino a 200 / posa.identity.v1) | Quando l'IA ricorda una preferenza |
|Preferenze dell'interfaccia (lingua, livello di autorizzazione, ricerca web, modello, stile di attesa, personaggio) | localStorage del dispositivo | Quando modifichi le impostazioni |
|Zoom della vista | sessionStorage del dispositivo (posa.zoom.stage-scale) | Quando fai zoom |
|Modelli 3D importati | IndexedDB del dispositivo (posa.local-characters) | Quando importi un GLB |
|File scritti dall'IA stessa | IndexedDB del dispositivo (posa-agent-fs) | Quando l'IA usa uno strumento file |
|Registri di test (**solo se attivi «registra i dati di test»**) | localStorage del dispositivo (posa.test-records.v1, con limite di dimensione) e IndexedDB (posa-feedback-v3) | Dopo l'attivazione |
|Chiave API | Desktop: ~/.posa/agent-keys.json (AES-256-GCM, chiave master protetta da DPAPI di Windows). Android: spazio privato dell'app (chiave nel Keystore di sistema) | Quando salvi la chiave |

> **Importante**: la chiave API non entra nel browser, né in localStorage, né nell'app, e non viene distribuita con essa.

## 2. Cosa esce dal dispositivo e chi lo riceve

Il browser **comunica solo con il proxy locale su 127.0.0.1**; ogni trasferimento esterno passa da quel servizio locale. Il browser non si collega direttamente ad alcun dominio esterno.

| Destinatario | Contenuto inviato | Finalità | Quando |
|---|---|---|---|
|Il provider di IA che scegli in Impostazioni (DeepSeek, OpenAI, Anthropic, Gemini, xAI, Qwen, Kimi, minimax, Zhipu GLM, Mistral, Groq, OpenRouter e altri) |Le tue indicazioni di posa, il contesto recente, gli angoli articolari attuali, i candidati di posa, le pose salvate e la memoria dell'IA |Capire la tua intenzione e produrre un piano eseguibile |Dopo il tuo consenso, a ogni turno di IA |
|Lo stesso provider (controllo visivo) |**Schermate del personaggio** |Far vedere all'IA prima che giudichi |Se è attivo «consentire l'analisi delle schermate del personaggio» |
|Lo stesso provider (quando alleghi una foto) |**La foto che hai allegato** |Estrarre informazioni utili sulla posa da una foto di riferimento |Quando alleghi una foto in chat |
|DeepSeek (ricerca web e recupero pagine) |La query (fino a 128 caratteri) e l'URL da recuperare |Cercare pagine pubbliche e leggerne una |Con la ricerca su «automatico» o con la tua conferma |
|Endpoint del catalogo modelli |Solo la chiave API |Scoprire quali modelli sono disponibili |All'apertura delle impostazioni o al cambio di provider |
|Provider (sonda di validità della chiave) |La stringa fissa «好» |Verificare se la chiave è valida o senza credito |Al salvataggio della chiave o all'apertura delle impostazioni |

**Prima del primo invio Posa spiega separatamente destinatario, contenuto e finalità e ti lascia scegliere tra accettare e rifiutare. Se rifiuti, nessuna di queste richieste viene inviata e la libreria locale di pose, le pose salvate e la modifica delle pose continuano a funzionare.**
Puoi revocare il consenso in Impostazioni → Privacy. Dopo la revoca nessuna di queste richieste viene inviata.

## 3. Conservazione

- **Dati sul dispositivo**: restano finché non li cancelli. Le pose salvate sono limitate a 300, la memoria dell'IA a 200 e i registri di test hanno limiti di dimensione; **gli eventi di test in IndexedDB oggi non scadono da soli** (da verificare: aggiungere cancellazione in un tocco e un periodo di conservazione).
- **Dati inviati ai provider**: per quanto tempo restano e se vengono usati per l'addestramento dipende **dalla policy di ciascun provider**. Posa non assume impegni al riguardo e non ha ottenuto conferme scritte (da verificare: confermare con ogni provider e elencare qui).
- **Ricerca web**: query e URL vengono inviati ai servizi di ricerca e recupero di DeepSeek, con la stessa riserva (da verificare).

## 4. Le tue scelte

| Cosa vuoi | Dove |
|---|---|
|Non inviare schermate del personaggio |Impostazioni → Modelli e servizi → disattiva «consentire l'analisi delle schermate del personaggio» |
|Spegnere del tutto la ricerca web |Impostazioni → Modelli e servizi → Ricerca web → Spenta |
|Revocare il consenso |Impostazioni → Privacy → Revoca consenso |
|Cancellare la memoria dell'IA |Impostazioni → Privacy → Cancella memoria IA |
|Cancellare tutti i dati locali |Impostazioni → Privacy → Cancella tutti i dati del dispositivo |
|Eliminare una posa salvata |Eliminala dal pannello delle pose salvate (si può annullare) |
|Eliminare la chiave API |Impostazioni → Modelli e servizi → Elimina chiave |
|Usare l'app senza IA |Basta non accettare; la libreria foto, le pose salvate, la modifica e l'export PNG funzionano offline |

## 5. Minori

Il prodotto è rivolto a utenti adulti e non raccogliamo consapevolmente dati personali di minori.
(Da verificare: limite di età per area, iter di consenso del tutore e come viene verificata l'età.)

## 6. Modifiche e contatti

Se questa informativa cambia, la data di entrata in vigore è mostrata nell'app: Impostazioni → Privacy.
(Da verificare: denominazione legale, indirizzo di contatto, contatti per area e nomina di un responsabile della protezione dei dati.)

<!-- doc: terms -->
# Condizioni d'uso di Posa

Versione: 2026-11-22. Si applica a Posa 2.84. Stato: bozza, in attesa di revisione legale.

## 1. Avvertenza importante

**Le pose generate sono solo un riferimento fotografico; adattale al tuo stato fisico e all'ambiente di ripresa.**

Posa produce **parametri di posa del corpo e suggerimenti**, non consulenza medica, riabilitativa o sportiva.
Valuta e adatta sempre ogni posa in base alla tua salute, alla stanchezza, allo spazio e alla luce;
interrompi subito se avverti fastidio, dolore o perdi l'equilibrio e segui prima il consiglio di un medico, di un trainer o del personale presente.
Ti assumi le conseguenze di copiare esattamente una posa suggerita.

## 2. Il servizio

Posa è uno strumento di posa con IA e un corpo digitale: descrivi in linguaggio naturale la posa che vuoi, l'IA produce parametri di articolazione eseguibili e l'app mostra un'anteprima del personaggio sul tuo dispositivo.
La versione attuale comprende una libreria fotografica di pose (500 pose comuni in 10 categorie), salvataggio e ripristino delle pose, modifica delle pose, esportazione PNG e, a richiesta, ricerca web e analisi di foto di riferimento.

## 3. Account e dispositivo

Posa usa oggi l'IA **con la tua stessa chiave API**: inserisci la chiave di un provider, il servizio locale la cifra e la conserva, e non entra mai nel browser né nell'app.
Costi e responsabilità derivanti dall'uso della tua chiave seguono il tuo accordo con quel provider.
(Da verificare: se serve un sistema di account, se esistono piani a pagamento e le regole per gli account dei minori.)

## 4. I tuoi contenuti e la licenza

- Il testo che scrivi, le foto che alleghi e le pose che salvi sono **i tuoi contenuti**.
- Concedi a Posa solo ciò che **è necessario per erogare la funzione che chiedi** (per esempio inviare il tuo testo e i tuoi parametri al provider di modello che hai scelto perché generi un suggerimento).
- Posa non usa i tuoi contenuti per pubblicità, profilazione o vendita a terzi e non li trasferisce oltre i destinatari indicati nell'informativa sulla privacy.
- Puoi eliminare le pose salvate, svuotare la memoria e revocare il consenso in qualsiasi momento.

## 5. Disponibilità e modifiche

Posa è fornito «per quanto possibile», senza garanzia di servizio ininterrotto né di adattamento di un risultato a una determinata ripresa.
I parametri di posa generati dall'IA possono essere imprecisi e richiedono la tua verifica.
Possiamo aggiornare funzioni, supporto ai modelli o impostazioni predefinite; se cambia il modo in cui trattiamo i dati, l'informativa viene aggiornata e la data di entrata in vigore è mostrata nell'app.

## 6. Esclusione di responsabilità

Nei limiti consentiti dalla legge, Posa e i suoi collaboratori non rispondono di alcuna perdita diretta o indiretta derivante dall'uso del servizio.
Nulla di quanto sopra esclude i diritti che la normativa locale sui consumatori ti riconosce.

## 7. Diritto applicabile e contatti

(Da verificare: denominazione legale, sede, diritto applicabile e foro, risoluzione delle controversie, indirizzo di contatto e modalità di notifica dei cambiamenti.)
