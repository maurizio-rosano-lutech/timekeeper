# Timekeeper — branch timeline manager

Strumento leggero per Release Manager: analizza i branch di uno o più repository git, li disegna come
una **timeline sacra** con le sue varianti (ispirazione: la TVA di *Loki*) e permette di **riconvergere**
(merge) o **potare** (eliminare) ogni ramo con un click, sempre dopo aver mostrato il piano esatto dei
comandi git che verranno eseguiti.

- Zero dipendenze a runtime: Node ≥ 22.18 esegue direttamente i file `.ts` del server.
- Nessun framework lato web: TypeScript puro + SVG, bundle con esbuild.
- Nessun checkout nel tuo repository: i merge avvengono in un worktree temporaneo, la tua copia di lavoro non viene toccata.
- Ogni azione eseguita finisce in `data/audit.jsonl`.

## Avvio rapido

```bash
npm install
cp repos.config.example.json repos.config.json   # poi aggiungi i tuoi repository (o fallo dalla UI)
npm run dev        # server su http://127.0.0.1:4747 + rebuild automatico del client
```

`repos.config.json` contiene percorsi locali ed è ignorato da git; al primo avvio viene creato vuoto se manca.

Per un uso "da produzione":

```bash
npm run build && npm start
```

Variabili d'ambiente: `PORT` (default 4747), `TIMEKEEPER_CONFIG` (percorso del file di configurazione),
`TIMEKEEPER_DATA` (cartella per cache e registro). Il server ascolta solo su `127.0.0.1`.


## Configurazione dei repository

`repos.config.json` (schema in `repos.config.schema.json`):

```json
{
  "staleDays": 60,
  "repos": [
    {
      "id": "my-app",
      "name": "my_app",
      "path": "/percorso/assoluto/del/clone",
      "baseBranches": ["develop", "devel", "master", "main"],
      "protectedPatterns": ["develop", "devel", "master", "main", "release/*", "hotfix/*"]
    }
  ]
}
```

- `baseBranches`: candidati in ordine di priorità; il primo che esiste è la *sacred timeline* (quella da cui
  si misurano fork, ahead/behind e stato di merge). Gli altri esistenti compaiono come timeline secondarie
  nel dettaglio del branch.
- `protectedPatterns`: branch che l'interfaccia non permette mai di eliminare (il merge resta possibile).
- `staleDays`: giorni senza commit oltre i quali un branch non confluito è considerato inattivo.

Per riproporre lo strumento su un altro progetto basta aggiungere una voce a `repos` e riavviare.

## Come legge i branch

Per ogni nome di branch unisce la copia locale e quella remota (`origin` o il primo remoto); il remoto è la
fonte di verità, la divergenza locale/remoto è segnalata nel dettaglio. Per ogni timeline di base calcola:

| Dato | Comando git |
| --- | --- |
| confluito sì/no | `for-each-ref --merged <base>` (+ `ahead == 0`) |
| ahead / behind | `rev-list --left-right --count base...tip` |
| commit di merge | primo merge su `rev-list --ancestry-path --merges --reverse tip..base` |
| punto di fork | `merge-base <merge>^1 tip` se confluito, altrimenti `merge-base base tip` |
| commit propri | `rev-list --count fork..tip` |

I risultati sono memorizzati in `data/cache/<repo>.json` con chiave `(sha base, sha tip)`: un'analisi completa
di ~80 branch richiede meno di un secondo, le successive sono quasi istantanee.

### Stati e suggerimenti

| Stato | Significato | Suggerimento |
| --- | --- | --- |
| Confluito | tip già contenuto nella base primaria | **Da potare** |
| Remoto rimosso | esiste solo in locale e l'upstream è `[gone]` | **Da potare** |
| Inattivo | non confluito, nessun commit da più di `staleDays` | **Da rivedere** (o da potare se senza commit propri) |
| Attivo | non confluito, commit recenti | Mantieni (da rivedere se molto indietro rispetto alla base) |
| Release | `release/*` o `hotfix/*` non confluito | Mantieni / da rivedere |

I branch protetti ricevono al massimo "da rivedere": l'eliminazione resta manuale. Nota: i merge con
*squash* non sono rilevabili come "confluiti" (il tip non è antenato della base); appariranno come
inattivi con commit propri.

## La timeline (monitor TVA)

Il grafico riproduce il monitor della TVA: cornice beige, schermo scuro, **linea sacra** bianca che
ondeggia al centro, **vene** che si staccano e si allontanano, due **redline** rosse.

- **Sopra** la linea sacra: varianti aperte. La distanza dalla linea è la divergenza, cioè quanti commit
  della base mancano al branch (scala radice quadrata); la redline superiore è a 100 commit di ritardo.
  Il cartellino in punta è il bersaglio: pulsa se la variante è attiva, lampeggia se è un nexus event
  (inattiva), è pieno quando è selezionata.
- **Sotto**: varianti già riconvergite, come archi dal fork al merge; la profondità è la durata di vita.
- Le varianti nate da un altro branch (stesso punto di fork dalla base e storia condivisa) crescono dalla
  vena del genitore, come nel monitor; il tooltip dice da chi e quando.
- Colori: ambra = attiva, rosso = nexus event, oliva = orfana, oro = release, menta = riconvergita.
- **Selettore "Linea"** nell'header: scegli quale branch mettere al centro del monitor. Le *basi sacre*
  (develop/devel, master) ricalcolano fork, merge e divergenza rispetto a quella base. Qualsiasi altra
  variante può essere messa in vista come *variant line* (ambra tratteggiata): il monitor mostra solo ciò che
  è nato dai suoi commit o è confluito in lei dopo la sua nascita, così si vede subito se un branch ha
  generato figli o ha assorbito altri branch. I branch che condividono solo la storia del tronco, e quelli
  tagliati dal tronco dopo che la variante vi è confluita, non vengono mostrati. Sacri e non eliminabili
  restano solo i branch configurati (basi e `protectedPatterns`, es. `release/*`): mettere una variante in
  vista non la protegge.
- **Variante come tronco temporaneo.** Per i progetti lunghi che vivono su un feature branch indipendente da
  develop (es. `feature/INT093_Risolve_W3`, riallineato con le RC e alimentato dai branch dei task), scegli
  quella variante come linea e Timekeeper la tratta come develop:
  - appartengono alla linea i branch che condividono commit presenti solo sulla linea, o che vi sono confluiti
    con un merge che non è in develop: i riallineamenti con le RC non spostano la sua "nascita";
  - stati, suggerimenti, filtri, contatori, "Commit propri" e potatura multipla sono calcolati rispetto alla
    linea: un task già confluito nella linea è "Da potare" senza bisogno di "forza";
  - nel fascicolo il merge propone la linea come prima destinazione, con l'eliminazione automatica dopo il
    merge disponibile come per develop e master;
  - la linea compare in cima alla lista con il timbro "Linea" e non può essere potata finché è in vista;
    resta invece possibile riportarla in develop a fine progetto.
- Le etichette che si sovrapporrebbero restano nascoste finché non passi il mouse o selezioni il ramo.

## La timeline (dettagli)

- La linea ambra centrale è la base primaria (es. `develop`). I mesi sono sull'asse in alto, `NOW` a destra.
- **Sopra**: varianti ancora aperte (ambra = attive, rosso tratteggiato = inattive, grigio = orfane, oro = release).
  Il punto pulsante è l'ultimo commit.
- **Sotto**: varianti già riconvergite (verde acqua), dal punto di fork al merge commit.
- Passa il mouse per i dettagli, clicca per aprire il pannello con commit propri, rapporto con ogni base e azioni.
- Intervallo temporale selezionabile (30 giorni, 90 giorni, 6 mesi, 1 anno, tutto) o **personalizzato** con
  due date, per stringere il monitor su un periodo in cui sono nati molti branch: il periodo scelto viene
  mostrato esattamente, senza adattamento automatico, ed è salvato nell'indirizzo della pagina. I filtri
  della lista si riflettono sulla timeline.

## Tema TVA

La grafica è ispirata alla Time Variance Authority di *Loki*: palette ambra/crema su marrone profondo,
tratteggi che scorrono lungo la sacred timeline, scanline CRT e vignetta, linguette "FILE" per i repository,
contatori a LED, timbri di gomma al posto dei badge, schede d'analista e moduli d'ordine su carta.
Tutta la grafica (emblema, clessidra, orologio) è SVG originale: nessun asset protetto da copyright.

**Minute**, la mascotte-orologio nell'header (`web/src/mascot.ts`), è un personaggio originale in stile
*rubber hose*: segna l'ora reale con lancette che scattano, rimbalza, sbatte le palpebre, segue il cursore con
lo sguardo, saluta al passaggio del mouse e parla in un fumetto ripetendo le notifiche dell'ufficio. Reagisce
alle azioni: salta a ogni pruning, esulta a un merge riuscito, barcolla sugli errori. Un click la fa
rispondere. Con `prefers-reduced-motion` resta ferma.

- Palette (variabili CSS in `web/styles.css`): `#ff9a1f` ambra, `#ffb547` ambra chiaro, `#ffe9c7` crema,
  `#efe0bf` carta, `#d4bc94` tan, `#94845c` oliva istituzionale, `#4f2d1c` marrone, `#0d0703` / `#1a0d05` fondo,
  `#ff5a3c` allarme, `#6fd4b0` menta CRT, `#ffd966` oro.
- Font da Google Fonts (caricati via `<link>` in `web/index.html`, con fallback locali se offline):
  Orbitron (titoli, retro-futuristico), JetBrains Mono (interfaccia), Special Elite (macchina da scrivere per timbri e moduli).
- Per cambiare tema basta ridefinire le variabili `:root` in `web/styles.css`.
- `prefers-reduced-motion` disattiva tutte le animazioni.

Riferimenti usati per palette e tecniche: palette fan-made TVA su colorswall e color-hex,
l'orologio TVA open-source di stephenabv (scanline in `mix-blend-mode: screen`, glow a tre livelli,
tratteggi animati con `stroke-dashoffset`), l'analisi dell'estetica TVA di What to Watch.

## Azioni

Tutte le azioni fanno prima una chiamata in **dry-run**: il modale mostra i comandi e gli avvisi, e solo la
conferma esplicita li esegue.

- **Sync remoto**: `git fetch --prune --all`, poi rianalizza.
- **Riconverge** (`merge --no-ff`): worktree temporaneo staccato sul tip remoto della base, merge del tip remoto
  del branch; in caso di conflitto il merge viene abortito e i file in conflitto elencati. Con "push" il
  risultato viene pubblicato su `origin/<base>`; la copia locale della base viene aggiornata solo in
  fast-forward e solo se sicuro (altrimenti il pannello di esito dice cosa fare). La destinazione può essere
  una base sacra, una release o qualsiasi altra variante aperta (menu a gruppi nel pannello): per i bersagli
  non sacri il controllo "già confluito" è fatto con `merge-base --is-ancestor` e il piano avverte che il
  merge resta su quella variante finché lei stessa non confluisce.
  Con **"elimina il branch dopo il merge"** (solo verso una timeline di base, richiede il push e non è
  disponibile per i branch protetti) il branch sorgente viene potato in locale e sul remoto, ma solo dopo
  che merge e push sono riusciti; la copia locale resta se è in checkout o ha commit non pushati.
- **Pota**: `git branch -d` (o `-D` con "forza", richiesta per i branch non confluiti) e/o
  `git push origin --delete`. Il branch in checkout e quelli protetti non sono eliminabili.
- **Pota selezionati**: dalla lista, seleziona i branch "da potare" e eliminali in blocco (locale + remoto).
- **Nuova variante**: dal pannello di qualunque branch (anche develop o master, in cima alla lista) crei un
  nuovo branch a partire dal suo tip remoto (`git branch --no-track`), con push e checkout opzionali
  (il checkout è disabilitato se il repository ha modifiche locali).
- **Repository**: dall'header apri il registro dei repository: rimuovi quelli che non vuoi più osservare
  (solo dalla configurazione) o aggiungine altri sfogliando le cartelle del Mac; le cartelle con `.git`
  sono marcate con ◆ e hanno il pulsante "Aggiungi". Il file `repos.config.json` viene aggiornato.
- **Registro**: elenco cronologico delle azioni eseguite, con esito. Ogni potatura (anche quella dopo un
  merge) salva lo SHA eliminato: il pulsante **Ripristina** ricrea il branch in quel punto, con piano
  dry-run e push opzionale. Il ripristino è rifiutato se il nome è stato riutilizzato o se il commit non è
  più nel repository locale.
- **Report**: nel registro varianti copia negli appunti un elenco Markdown della lista filtrata, raggruppato
  per suggerimento con autore, età, commit e motivazione, pronto da mandare al team prima di potare.

### Ricerca, ordinamento e tastiera

- La ricerca filtra per nome del branch **o autore**; "Ordina" sceglie tra nome, ultimo commit (recenti o
  vecchi), commit propri e ritardo sulla base, e la scelta viene ricordata.
- Scorciatoie: `/` cerca, `↑`/`↓` o `j`/`k` scorrono la lista e aprono il fascicolo, `Spazio` spunta il
  branch per la potatura multipla, `Invio` apre la riga a fuoco, `Esc` chiude modulo, ricerca o fascicolo.
  `?` mostra la legenda.
- I contatori dell'header (attive, riconvergite, nexus, orfane) filtrano la lista; un secondo clic toglie
  il filtro. Il filtro **Miei** mostra i branch il cui ultimo autore è il `user.name` git del repository.
- La vista corrente (repository, linea, filtro, ricerca, branch selezionato) è salvata nell'indirizzo della
  pagina: un ricaricamento o un segnalibro riaprono la stessa vista.

## API (per integrazioni o script)

| Metodo e percorso | Descrizione |
| --- | --- |
| `GET /api/repos` | repository configurati |
| `GET /api/repos/:id/snapshot?refresh=1&base=<branch>` | analisi completa (cache in memoria senza `refresh`); con `base` calcola le relazioni anche verso quel branch e segna quali varianti gli sono legate |
| `GET /api/repos/:id/commits?branch=` | commit propri del branch |
| `POST /api/repos/:id/fetch` | fetch --prune |
| `POST /api/repos/:id/actions/merge` | `{ branch, into, push, deleteAfter?, line?, dryRun }`; con `line` la variante in vista vale come tronco |
| `POST /api/repos/:id/actions/delete` | `{ branch, scope: local|remote|both, force, line?, dryRun }`; con `line` un branch confluito nella linea è "confluito" |
| `POST /api/repos/:id/actions/branch` | `{ name, from, push, checkout, dryRun }` |
| `POST /api/repos/:id/actions/restore` | `{ branch, sha, push, dryRun }` ricrea un branch potato |
| `GET /api/fs/list?path=` | elenco sottocartelle (con flag `isGit`) per scegliere un repository |
| `POST /api/config/repos` | `{ path, name?, id?, baseBranches?, protectedPatterns? }` aggiunge un repository |
| `DELETE /api/config/repos/:id` | toglie un repository dalla configurazione |
| `GET /api/audit?repo=` | registro azioni |

## Struttura

```
server/   index.ts (http + routing + static), analyze.ts (analisi branch), actions.ts (merge/delete/fetch/audit), git.ts
shared/   types.ts (contratti condivisi server/client)
web/      index.html, styles.css, src/{main,timeline,api,format}.ts → dist/main.js (esbuild)
scripts/  dev.mjs (watch server + client), build.mjs
data/     cache/ e audit.jsonl (ignorati da git)
```

Typecheck: `npm run typecheck`.
