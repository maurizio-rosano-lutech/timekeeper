# Timekeeper · Evoluzione UI/UX e funzionale

Documento di analisi e proposta, prodotto sul branch `feat/ux-evolution`.
Stato: **analisi completa, interventi P0, P1 e P2 implementati e verificati** (vedi §8 e §11).

---

## 1. Executive summary

Timekeeper è uno strumento locale per Release Manager: analizza i branch di uno o più repository git,
li mostra come "varianti" su una *sacred timeline* in stile TVA e permette di potarli, riconvergerli
(merge) o crearne di nuovi, sempre con un piano in dry-run e una conferma esplicita.

Il prodotto ha una base solida e un'identità forte: analisi git accurata e veloce (cache per SHA),
azioni sicure (worktree temporaneo, branch protetti, audit), una visualizzazione che rende leggibile a
colpo d'occhio lo stato di decine di branch.

Le opportunità principali non sono estetiche ma di **sicurezza operativa e produttività**:

| # | Opportunità | Perché conta |
|---|---|---|
| 1 | **Ripristino dei branch potati** | Oggi una potatura sbagliata è recuperabile solo a mano dal reflog; il registro non conserva lo SHA. È l'unico vero punto di rischio in uno strumento che cancella. |
| 2 | **Lista utilizzabile da tastiera** | Il Release Manager scorre decine di righe: oggi serve il mouse per ogni selezione e le righe non sono raggiungibili con Tab. |
| 3 | **Header compatto su schermi medi** | A 1024×768 l'header occupa 225 px (29% dell'altezza) e comprime il monitor, che è il cuore del prodotto. |
| 4 | **Ricerca per autore e ordinamento** | La domanda tipica è "di chi sono i branch vecchi?": oggi si cerca solo per nome e l'ordine è fisso. |
| 5 | **Report condivisibile** | Prima di potare si avvisano gli autori: oggi bisogna copiare i nomi a mano. |

Quello che **non** serve: restyling, nuove viste, automazioni di potatura, funzioni AI. Il prodotto
funziona; va reso più sicuro e più rapido da usare, non più ricco.

---

## 2. Analisi UI/UX

### Struttura

- **Header**: brand e mascotte, linguette dei repository, contatori di stato, selettori (linea, intervallo),
  azioni globali (Sync, Rianalizza, Registro, Repository).
- **Registro varianti** (colonna sinistra): ricerca, filtri per suggerimento, basi sacre fissate in alto,
  righe con timbro di suggerimento e checkbox per la potatura multipla.
- **Monitor** (centro): timeline con vene per le varianti aperte (sopra) e archi per quelle riconvergite
  (sotto), redline di divergenza, tooltip, selezione.
- **Fascicolo** (drawer destro): stato, nota dell'analista, ultimo commit, rapporto con le basi, commit
  propri, azioni (nuovo branch, merge, potatura).
- **Moduli** (modali): piano dry-run, conferma, esito; registro; gestione repository.

### Punti di forza da preservare

1. **Modello di sicurezza**: dry-run sempre, conferma esplicita, worktree temporaneo per i merge,
   protezione per pattern, audit append-only. È ciò che rende lo strumento usabile su repository reali.
2. **Suggerimento per ogni branch** con motivazione leggibile ("Confluito in develop il …"): trasforma i
   dati in decisioni.
3. **Monitor**: la distanza dalla linea codifica il ritardo, il lato codifica aperto o riconvergito, il
   colore lo stato. Una sola occhiata dice dove sono i problemi.
4. **Coerenza del linguaggio TVA**: timbri, moduli, varianti, nexus event. Il tema non è decorazione: dà
   nomi memorabili agli stati.
5. **Zero dipendenze runtime**, avvio immediato, cache persistente.
6. **Linea di vista su qualsiasi branch**, finestra temporale adattiva, fork tra varianti.

### Criticità rilevate

| Area | Criticità | Evidenza |
|---|---|---|
| Sicurezza | Nessun ripristino dopo la potatura; lo SHA eliminato non è registrato | il registro contiene solo un riepilogo testuale |
| Accessibilità | Righe della lista non focusabili, nessuna navigazione da tastiera, nessuno stile di focus su righe e pulsanti | 0 righe con `tabindex`; unico tasto gestito: Esc |
| Responsive | Header alto 225 px a 1024×768; il pulsante "Sync" va a capo su due righe | misurato nel browser |
| Ricerca | Solo per nome; l'autore, informazione chiave per la pulizia, non è ricercabile | `matchesFilter` |
| Ordinamento | Ordine alfabetico fisso; impossibile vedere prima i branch più vecchi o più indietro | `renderList` |
| Comunicazione | Nessun modo di esportare l'elenco dei branch da potare per avvisare il team | — |
| Ridondanza minore | Toast e fumetto della mascotte ripetono lo stesso messaggio | voluto, da monitorare (§7) |

### Cosa non presenta criticità

Monitor, drawer, moduli di conferma, flusso di merge e potatura, gestione repository: funzionano e sono
coerenti. **Non vanno modificati.**

---

## 3. Benchmark competitivo

| Prodotto | Soluzione | Problema risolto | Limiti | Adattabile? |
|---|---|---|---|---|
| **GitHub · Branches** | Pulsante *Restore* dopo l'eliminazione di un branch | Annulla un errore senza riga di comando | Disponibile solo per i branch delle PR | **Sì, priorità alta**: stessa idea, basata sullo SHA salvato nel registro |
| **GitHub · Branches** | Schede *Yours / Active / Stale* | Separa i branch per responsabilità e attività | Nessuna azione massiva | Già coperto dai filtri; la ricerca per autore copre *Yours* |
| **GitLab** | *Delete merged branches* con esclusione dei protetti | Pulizia massiva sicura | Nessuna anteprima per branch | Già coperto (potatura multipla con piano) |
| **Linear / Superhuman** | Navigazione completa da tastiera (j/k, Invio, /) | Velocità su liste lunghe | Curva di apprendimento | **Sì**: frecce e j/k, Invio, "/" per cercare, Esc già presente |
| **GitKraken / Fork / Tower** | Grafo con badge ahead/behind, ordinamento della lista | Capire subito i branch indietro | Grafo commit per commit, illeggibile con molti branch | Ordinamento sì; il grafo commit per commit no, il monitor è più leggibile |
| **git-trim / git-sweep** | Elenco dry-run stampabile prima della pulizia | Condividere il piano | Solo riga di comando | **Sì**: report Markdown negli appunti |
| **Graphite** | Branch impilati (stacked) | Vedere chi dipende da chi | Richiede il proprio workflow | Già coperto (fork tra varianti, linea di vista) |
| **Command palette** (VS Code, Linear) | Ricerca delle azioni da tastiera | Accesso rapido | Utile solo con molte azioni | **No per ora**: le azioni sono poche e già visibili |

---

## 4. Funzionalità da preservare

Tutte le funzionalità esistenti restano invariate, in particolare:

- analisi, cache, stati e suggerimenti; basi sacre e pattern protetti;
- dry-run e conferma per ogni azione; worktree temporaneo per i merge; potatura dopo merge;
- monitor: vene, archi, redline, finestra adattiva, linea di vista, effetto di potatura;
- drawer, creazione branch, gestione repository, registro;
- identità visiva: palette, font, timbri, moduli TVA, mascotte.

---

## 5. Miglioramenti consigliati (UI/UX)

| ID | Intervento | Motivo | Beneficio |
|---|---|---|---|
| U1 | **Navigazione da tastiera nella lista**: righe focusabili, ↑/↓ o j/k per spostare la selezione, Invio per aprire, "/" per la ricerca, stili `:focus-visible` | Accessibilità e velocità | Esame di decine di branch senza mouse; WCAG 2.1.1 |
| U2 | **Header compatto fino a 1280 px**: pulsanti su una riga, contatori più bassi, riga HEAD ridotta | Il monitor è l'area di lavoro | Più spazio verticale al monitor sugli schermi medi |
| U3 | **Ricerca per autore** nello stesso campo | La pulizia parte da "di chi è?" | Nessun nuovo controllo, solo un campo più utile |
| U4 | **Ordinamento della lista**: nome, ultimo commit, commit propri, ritardo | Trovare subito i casi peggiori | Un select compatto sotto i filtri, scelta ricordata |

## 6. Nuove funzionalità

| ID | Funzione | Motivo | Beneficio |
|---|---|---|---|
| F1 | **Ripristino dei branch potati** dal Registro: lo SHA locale e remoto viene salvato a ogni potatura (anche dopo un merge), il Registro mostra "Ripristina" con piano dry-run (`git branch <nome> <sha>`, push opzionale) | Unico punto di rischio dello strumento | Errori annullabili in un click, fiducia nella potatura multipla |
| F2 | **Report Markdown negli appunti** dell'elenco filtrato, raggruppato per suggerimento con autore, età e commit | Avvisare gli autori prima di potare | Messaggio pronto per chat, email o ticket, senza copia-incolla manuale |

---

## 7. Proposte scartate

| Proposta | Esito | Motivazione |
|---|---|---|
| Potatura automatica pianificata | NON CONSIGLIATO | Toglie la decisione umana su un'azione distruttiva: contraddice il modello di sicurezza |
| Suggerimenti AI sui branch | NON CONSIGLIATO | Le regole attuali sono deterministiche e spiegabili; un modello aggiungerebbe costo e opacità senza dati migliori |
| Dashboard personalizzabile | NON CONSIGLIATO | Tre aree fisse e chiare; la personalizzazione aggiungerebbe complessità per un solo tipo di utente |
| Tema chiaro | NON CONSIGLIATO | Rompe l'identità TVA; il tema attuale ha contrasti adeguati |
| Collaborazione multiutente, notifiche | NON CONSIGLIATO | Strumento locale per una persona; servirebbero un backend condiviso e l'autenticazione |
| Grafo commit per commit | NON CONSIGLIATO | Illeggibile oltre poche decine di branch; il monitor risolve meglio lo stesso problema |
| Command palette | OPZIONALE (P3) | Poche azioni, già visibili; da rivalutare se le azioni crescono |
| Mascotte silenziabile | OPZIONALE (P3) | La ripetizione toast più fumetto è voluta; da introdurre solo se risulta fastidiosa |

---

## 8. Roadmap e matrice di priorità

Punteggi da 1 a 5: **V** valore per l'utente, **I** impatto sul prodotto, **F** frequenza d'uso,
**C** coerenza, **E** facilità di implementazione.

| ID | Intervento | V | I | F | C | E | Classe | Priorità | Stato |
|---|---|---|---|---|---|---|---|---|---|
| F1 | Ripristino branch potati | 5 | 5 | 2 | 5 | 3 | ESSENZIALE | **P0** | implementato |
| U1 | Navigazione da tastiera | 4 | 3 | 5 | 5 | 4 | ALTO VALORE | **P1** | implementato |
| U2 | Header compatto | 3 | 3 | 5 | 5 | 5 | ALTO VALORE | **P1** | implementato |
| U3 | Ricerca per autore | 4 | 3 | 4 | 5 | 5 | ALTO VALORE | **P1** | implementato |
| U4 | Ordinamento lista | 4 | 3 | 4 | 5 | 4 | ALTO VALORE | **P1** | implementato |
| F2 | Report Markdown | 4 | 3 | 3 | 5 | 4 | ALTO VALORE | **P1** | implementato |
| P2-a | Stato nell'URL (repo, branch, linea, filtro, ricerca) per non perdere il contesto al reload | 3 | 2 | 3 | 5 | 4 | UTILE | P2 | implementato |
| P2-b | Contatori dell'header cliccabili come filtri (attive, riconvergite, nexus, orfane) | 3 | 2 | 3 | 5 | 4 | UTILE | P2 | implementato |
| P2-c | Filtro "Miei" basato sul nome git configurato nel repository | 3 | 2 | 3 | 5 | 4 | UTILE | P2 | implementato |
| P2-d | Legenda delle scorciatoie (tasto "?" o pulsante nella lista) | 2 | 2 | 2 | 5 | 5 | UTILE | P2 | implementato |
| P3-a | Command palette | 2 | 2 | 2 | 4 | 2 | OPZIONALE | P3 | — |
| P3-b | Mascotte silenziabile | 2 | 1 | 2 | 5 | 5 | OPZIONALE | P3 | — |

Ordine di implementazione: F1, poi U3 e U4, poi U1, U2 e F2. Prima la sicurezza, poi ciò che si usa
ogni giorno.

---

## 9. Rischi e dipendenze

| Rischio | Mitigazione |
|---|---|
| Il ripristino dipende dalla presenza dei commit nel repository locale; dopo un `git gc` aggressivo un commit non referenziato può sparire | Il piano verifica l'esistenza del commit con `git cat-file -e` e lo dice chiaramente; di norma i commit potati restano disponibili per settimane |
| Le voci di registro precedenti a questa versione non hanno lo SHA | Il pulsante "Ripristina" compare solo sulle voci che lo contengono |
| Ripristinare un branch il cui nome è stato riutilizzato | Il server rifiuta se il nome esiste già, in locale o sul remoto |
| Scorciatoie da tastiera in conflitto con i campi di testo | Ignorate quando il focus è in un campo o con un modale aperto |
| Header compatto che nasconde informazioni | Nessuna informazione rimossa: cambiano solo dimensioni e a capo |

Nessuna nuova dipendenza, nessuna modifica all'analisi git o alle strutture dati esistenti: il registro
guadagna solo campi opzionali.

---

## 10. Criteri di successo

| Indicatore | Obiettivo |
|---|---|
| Branch potati per errore e non recuperabili | **0**: ogni potatura registrata ha un ripristino possibile |
| Esame di 20 branch in sequenza | Interamente da tastiera |
| Altezza dell'header a 1024×768 | ≤ 170 px (era 225 px) |
| "Di chi sono i branch da potare?" | Una ricerca per autore o un report negli appunti |
| Regressioni | Nessuna: typecheck pulito, merge, potatura e creazione verificati in dry-run, monitor invariato |

---

## 11. Verifica e autovalutazione

### Verifiche eseguite

| Intervento | Verifica | Esito |
|---|---|---|
| F1 Ripristino | Repository usa e getta con remoto locale, server isolato: potatura reale, SHA nel registro, ripristino reale in locale e sul remoto, poi lo stesso dall'interfaccia (Registro, piano, conferma, timbro "Restored") | ✅ |
| F1 Ripristino | Merge con potatura automatica: lo SHA viene salvato allo stesso modo | ✅ |
| F1 Ripristino | Casi limite: nome già riutilizzato, commit inesistente, push fallito (la potatura non parte) | ✅ rifiutati con messaggio chiaro |
| U1 Tastiera | Frecce e j/k scorrono e aprono il fascicolo, Spazio spunta e mantiene il focus, Esc deseleziona, "/" porta alla ricerca anche con Maiusc (tastiera italiana) | ✅ |
| U2 Header | Altezza a 1024×768 | ✅ 167 px (era 225 px, obiettivo ≤ 170) |
| U3 Autore | Ricerca "rosano" | ✅ 26 risultati per autore |
| U4 Ordinamento | "Ultimo commit (vecchi)" porta in cima i branch più vecchi; scelta ricordata al reload | ✅ |
| F2 Report | Lista "Da potare": report raggruppato con autore, età, commit, motivazione | ✅ (se il browser nega gli appunti compare il testo da copiare) |
| Regressioni | Typecheck; dry-run di merge, merge con potatura, potatura, creazione branch; linea di vista; monitor e fascicolo; console senza errori | ✅ |

### Autovalutazione critica

- **Le funzioni esistenti funzionano ancora?** Sì. Nessun flusso è cambiato: ogni azione mantiene dry-run e
  conferma. Il registro ha solo campi in più, compatibili con le voci vecchie.
- **È davvero meglio?** Il ripristino elimina l'unico errore irreparabile. Tastiera, ricerca per autore e
  ordinamento accorciano il lavoro quotidiano senza aggiungere pannelli o passaggi.
- **Complessità aggiunta?** Contenuta: un endpoint, un select, un pulsante, un gestore di tasti. Nessuna
  dipendenza nuova.
- **Coerenza visiva?** Tutto usa componenti esistenti (moduli TVA, timbri, pulsanti, select). L'unico
  elemento nuovo, la barra "Ordina / Report", riprende lo stile dei filtri.
- **Difetto trovato e corretto durante la verifica**: i messaggi di errore lunghi uscivano dal modulo del
  Registro. Ora vanno a capo.

### Limiti noti

- Il ripristino funziona finché il commit è nel repository locale. Di norma vale per settimane, ma un
  `git gc --prune=now` lo impedisce. Il piano lo segnala.
- Le potature fatte prima di questa versione non hanno lo SHA e non mostrano "Ripristina".
- Il report usa gli appunti del browser: se il permesso è negato compare il testo da copiare a mano.
- Le scorciatoie non sono ancora elencate nell'interfaccia (solo nel README e nel segnaposto della
  ricerca). Se servisse, una legenda richiamabile con "?" è un'aggiunta P2 a basso costo.

### Secondo giro: interventi P2

| Intervento | Verifica | Esito |
|---|---|---|
| P2-a Stato nell'URL | Indirizzo con linea di vista su una variante, filtro "In corso", ricerca e branch: al caricamento si riapre esattamente quella vista | ✅ |
| P2-b Contatori cliccabili | "nexus" filtra la lista (6 righe), compare la pillola "Nexus 6 ✕", il contatore resta evidenziato; secondo clic toglie il filtro | ✅ |
| P2-c Filtro "Miei" | Nome git del repository letto dall'analisi; pillola "Miei 26", visibile solo se ci sono branch propri | ✅ |
| P2-d Legenda | Tasto "?" (anche con Maiusc) e pulsante "?" accanto a Report | ✅ |
| Difetto trovato e corretto | Nel fascicolo, "Rapporto con le timeline di base" spezzava i nomi lettera per lettera quando la linea di vista aveva un nome lungo: ora i nomi restano su una riga e i lunghi vengono troncati | ✅ |

Autovalutazione: nessuno dei quattro interventi aggiunge pannelli o passaggi. I contatori, prima solo
decorativi, ora hanno una funzione; il filtro "Miei" compare solo quando serve; lo stato nell'URL non si
vede ma evita di ricostruire la vista dopo ogni ricaricamento.

Limite: lo stato nell'URL descrive la vista ma non le spunte della potatura multipla, che restano volutamente
volatili (un'azione distruttiva non deve sopravvivere a un ricaricamento).

### Prossimi passi

Restano solo i P3 (command palette, mascotte silenziabile), da rivalutare con l'uso reale.
