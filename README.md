# 📚 CourseMind

**Un assistant de révision qui répond à tes questions à partir de tes propres cours (PDF), en citant la source exacte : matière, chapitre, page.**

CourseMind combine **RAG**, un **serveur MCP** et un **agent LLM** : tu déposes tes PDF de cours, tu poses une question, et l'agent cherche lui-même dans tes cours avant de répondre. S'il ne trouve rien, il le dit au lieu d'inventer.

```
Q : C'est quoi le « One best way » ?
R : Selon Taylor, il n'existe qu'une seule manière optimale d'accomplir une tâche,
    identifiée par l'étude des temps et des mouvements [sociologie chap01 p.5-8].
```

---

## ✨ Fonctionnalités

- **Questions-réponses sourcées** : chaque affirmation est suivie d'une citation `[matière chapNN p.X]`.
- **Recherche hybride** : sémantique (embeddings) + plein texte en français, fusionnées par *Reciprocal Rank Fusion*, avec un reranker *cross-encoder* en option.
- **Serveur MCP** : les cours sont exposés sous forme d'outils utilisables par l'agent, mais aussi par n'importe quel client MCP (Claude Desktop, etc.).
- **Agent avec mémoire** : historique stocké dans PostgreSQL et résumé glissant des anciens échanges.
- **Multi-LLM** : Gemini ou Groq, avec repli automatique si le premier échoue.
- **Quiz (QCM)** générés à partir d'un chapitre, chaque question renvoyant à sa source.
- **Ajout de PDF depuis l'interface web** : glisser-déposer, parcourir tes fichiers, ou choisir un PDF déjà présent dans `data/`. Après l'indexation, un bouton « Poser des questions sur ce PDF » préconfigure le chat sur la bonne matière et le bon chapitre.
- **Banc d'évaluation** : questions de référence, questions pièges hors cours et un LLM-juge croisé.

### Upload de PDF : ce qui est vérifié

- **Côté navigateur et côté serveur** : extension, type MIME, signature du fichier (`%PDF`) et taille maximale de 25 Mo.
- **Nom de fichier** assaini et rendu unique ; le dossier de destination reste toujours sous `data/<matière>/`.
- **Contrôle qualité de l'extraction** : les pages illisibles sont rejetées (l'interface indique « N passages indexés · M pages conservées »).
- **Matière** : une matière existante ou un nouveau slug (minuscules, chiffres, `_`).
- **Chapitre déjà indexé** : l'interface demande confirmation, car le pipeline remplace le PDF du chapitre.
- L'indexation réutilise le même service que l'outil MCP `ingest_pdf`.

---

## 🏗️ Architecture

```
                 ┌──────────────────────────── Ingestion ────────────────────────────┐
  data/<matière>/chapNN-titre.pdf ─► extraction (unpdf) ─► contrôle qualité ─► découpage
                                                                    (900 car., chevauchement 150)
                                                                               │
                                                     embeddings locaux (multilingual-e5-base)
                                                                               ▼
                                                     ┌─────────────────────────────────────┐
                                                     │ PostgreSQL + pgvector               │
                                                     │ • index HNSW (cosinus)              │
                                                     │ • index GIN tsvector (français)     │
                                                     │ • conversations, messages, votes    │
                                                     └─────────────────────────────────────┘
                                                                               ▲
  ┌──────────────┐    HTTP     ┌────────────────┐   MCP (stdio)   ┌────────────┴───────────┐
  │ Interface web│ ──────────► │ Serveur Express│ ──────────────► │ Serveur MCP CourseMind │
  │ (chat, quiz, │ ◄────────── │ + agent LLM    │ ◄────────────── │ 5 outils + prompt quiz │
  │  upload PDF) │             │ (Gemini/Groq)  │                 └────────────────────────┘
  └──────────────┘             └────────────────┘
```

### Recherche (`src/rag/retrieval`)
1. **Vecteur** : la question est encodée avec `multilingual-e5-base` (préfixes `query:` / `passage:`), puis comparée aux passages via l'index HNSW.
2. **Plein texte** : `tsvector` PostgreSQL avec la configuration `french`.
3. **Fusion RRF** (k = 60) des deux classements, sur 30 candidats.
4. **Rerank** (optionnel, `precise=true`) : `bge-reranker-v2-m3` en ONNX int8.

Tous les modèles locaux tournent en ONNX via `@huggingface/transformers`, **sans appel réseau** : seul le LLM final est distant.

### Outils MCP (`src/mcp/server.ts`)

| Outil | Rôle |
|---|---|
| `list_courses` | Liste les matières et chapitres disponibles |
| `search_course` | Recherche hybride, avec filtre par matière/chapitre et rerank optionnel |
| `get_chapter` | Renvoie le contenu d'un chapitre (paginé) |
| `get_quiz_material` | Sélectionne des passages variés pour générer un QCM |
| `ingest_pdf` | Ajoute un PDF au corpus |

Plus un prompt MCP `quiz`. Les outils sont typés avec **Zod** (entrées et sorties). Ceux en lecture seule sont annotés `readOnlyHint`. Les erreurs d'argument renvoient un message lisible pour que l'agent puisse corriger son appel.

---

## 📊 Évaluation

54 questions de référence sur deux matières (sociologie, réseaux IP), plus 8 **questions pièges hors cours**, où la bonne réponse est « ce n'est pas dans le cours ».

**Méthode de notation** : chaque réponse est d'abord notée par mots-clés attendus ; celles qui échouent passent ensuite devant un **LLM-juge croisé** (Gemini juge Groq et inversement, un modèle ne juge jamais ses propres réponses). Les mots-clés seuls sous-estiment les bonnes réponses reformulées, d'où le juge. Le juge est lui-même un LLM : ces scores ne remplacent pas une vérification humaine.

| Modèle | Réponses correctes (juge) | dont mots-clés seuls | Cite la matière | Phrases sourcées | Refus sans chercher | Latence médiane |
|---|---|---|---|---|---|---|
| **Gemini** | **98 %** | 75 % | **100 %** | **74 %** | **0** | 6,5 s |
| **Groq** | 87 % | 86 % | 88 % | 18 % | 6 | **3,2 s** |

**Questions hors cours (Gemini)** : 8 refus corrects sur 8 d'après le juge (81 % en mots-clés seuls).

**Ce qu'on en retire** : Gemini est plus lent mais meilleur sur la justesse *et* sur la traçabilité : il cite presque toujours ses sources et ne refuse jamais sans avoir cherché. Groq est environ deux fois plus rapide, mais cite rarement ses sources et refuse parfois de répondre sans chercher. C'est pour ça que Gemini est le modèle par défaut et Groq le repli.

> Groq a été évalué sur 51 questions (24 en réseaux IP au lieu de 27). Gemini sur les 54.

---

## 🚀 Installation

### Prérequis
- Node.js 20+
- Docker (pour PostgreSQL + pgvector)
- Une clé API [Gemini](https://aistudio.google.com/) et/ou [Groq](https://console.groq.com/)

### 1. Base de données
```bash
docker compose up -d        # PostgreSQL 16 + pgvector sur le port 5433, schéma appliqué automatiquement
npm install
npm run db:check
```

### 2. Modèles locaux
Les modèles sont chargés depuis `models/`, sans téléchargement automatique :
```bash
hf download Xenova/multilingual-e5-base --local-dir models/Xenova/multilingual-e5-base
hf download onnx-community/bge-reranker-v2-m3-ONNX --local-dir models/onnx-community/bge-reranker-v2-m3-ONNX
```

### 3. Configuration
```bash
cp .env.example .env
```
Puis renseigne `GEMINI_API_KEY` / `GEMINI_MODEL` et/ou `GROQ_API_KEY` / `GROQ_MODEL`, ainsi que `LLM_PROVIDER` et `LLM_FALLBACK`.

### 4. Ajouter tes cours
**Depuis l'interface** : panneau « Ajouter un cours PDF » (voir plus haut).

**Depuis le disque** : place tes PDF dans `data/<matière>/`, avec un nom de la forme `chapNN-titre.pdf` :
```
data/
├── sociologie/chap01-theorie-des-organisations.pdf
└── reseaux_ip/chap04_ingenieurie_protocoles.pdf
```
```bash
npm run ingest     # idempotent : un PDF inchangé (même hash) n'est pas réindexé
```

### 5. Lancer
```bash
npm run dev        # interface web sur http://localhost:3000
```

---

## 🧰 Commandes

| Commande | Description |
|---|---|
| `npm run dev` | Serveur web + agent (rechargement auto) |
| `npm run ingest` | Indexe tous les PDF de `data/` |
| `npm run search -- "ma question"` | Teste la recherche seule (sans LLM) |
| `npm run eval` | Compare les modes de recherche : vecteur / texte / hybride / rerank |
| `npm run mcp` | Lance le serveur MCP seul (stdio) |
| `npx tsx --env-file=.env src/agent/ask.ts "question"` | Pose une question en ligne de commande |
| `npx tsx --env-file=.env src/agent/eval.ts --provider gemini` | Évaluation de bout en bout de l'agent |
| `npm test` | Tests unitaires |

### Utiliser CourseMind dans Claude Desktop
**Prérequis** : PostgreSQL lancé (`docker compose up -d`), modèles locaux présents dans `models/`, cours déjà indexés.

Ouvre **Paramètres → Application de bureau → Extensions → Modifier la configuration** (`claude_desktop_config.json`) et ajoute l'entrée `coursemind` dans `mcpServers`.

**Windows** (Claude Desktop lance le processus depuis `C:\Windows\system32` et ignore `cwd` : on se place donc dans le projet avec `cmd`) :
```json
{
  "mcpServers": {
    "coursemind": {
      "command": "cmd",
      "args": [
        "/c",
        "cd /d C:\\chemin\\vers\\coursemind && node --import tsx src/mcp/server.ts"
      ],
      "env": {
        "DATABASE_URL": "postgres://rag:rag@localhost:5433/coursemind"
      }
    }
  }
}
```

**macOS / Linux** :
```json
{
  "mcpServers": {
    "coursemind": {
      "command": "sh",
      "args": [
        "-c",
        "cd /chemin/vers/coursemind && node --import tsx src/mcp/server.ts"
      ],
      "env": {
        "DATABASE_URL": "postgres://rag:rag@localhost:5433/coursemind"
      }
    }
  }
}
```

Quitte complètement Claude Desktop (y compris depuis la barre des tâches), relance-le : `coursemind` doit apparaître avec le statut **En cours** dans Paramètres → Application de bureau → Extensions.

---

## 🗂️ Structure

```
src/
├── rag/
│   ├── ingest/      extraction PDF, contrôle qualité, découpage, indexation
│   ├── retrieval/   recherche hybride (RRF) + reranker
│   └── eval/        questions de référence + évaluation de la recherche
├── mcp/             serveur MCP (outils, prompt) et client stdio
├── tools/           implémentation des outils + schémas Zod
├── llm/             fournisseurs Gemini / Groq, prompt système
├── agent/           mémoire, évaluation de bout en bout, LLM-juge
└── server/          API Express + interface web (chat, quiz, upload)
db/schema.sql        schéma PostgreSQL / pgvector
```

---

## 🛣️ Limites connues et pistes d'amélioration

- [ ] **Questions à tableaux ou à distinctions fines** : l'échec restant de Gemini (res-13, explicite vs implicite) vient d'un contenu en tableau mal extrait.
- [ ] **Groq** : citer ses sources de façon plus systématique et ne plus refuser sans avoir cherché (6 cas).
- [ ] Répétition espacée : reposer les questions de quiz ratées.
- [ ] Brancher l'accès par code d'invitation et les quotas journaliers (`src/server/auth.ts`, `limits.ts`) pour un déploiement partagé.
- [ ] Support des PDF scannés (OCR) et des figures (v1 = texte seul).

---

## 🛠️ Stack

TypeScript · Node.js · Express · PostgreSQL · pgvector · Model Context Protocol · Gemini · Groq · Transformers.js (ONNX) · Zod · Docker