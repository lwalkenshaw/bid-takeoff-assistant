# Bid Takeoff Assistant

Turns construction bid documents (specs, bid schedules, scanned drawings) into a reviewed quantity
takeoff and posts it to accounting. Built for the way a sheet metal contractor actually works:
an estimator stays in charge, every number is traced back to the page it came from, and nothing
reaches the ledger without a human decision.

**New here, or not technical?** Read [How it works, in plain words](docs/HOW-IT-WORKS.md) first.

```mermaid
flowchart LR
    U["Upload PDF"] --> I["Ingest:<br/>text layer, or<br/>denoise + OCR"]
    I --> E["Extract:<br/>Claude, record_takeoff tool"]
    E --> V["Validate:<br/>schema, quote on page,<br/>quantity and unit in quote"]
    V --> R["Estimator review"]
    R --> S["Post to accounting:<br/>idempotent, retried,<br/>confirmed by signed webhook"]
    I --> Q["Hybrid search:<br/>BM25 + embeddings (pgvector)"]
    Q --> A["Ask: Claude answers from<br/>the passages, quotes checked"]
    Q --> R
    A --> R
```

## Quick start

Requirements: Node 20+. For uploading your own PDFs you also need `poppler-utils` and `tesseract-ocr`
on PATH (or use WSL or Docker). Without them, the two files in `samples/` still work: the API falls
back to stored page text and pre-rendered page images in `fixtures/pages`, and says so in the notes.

```bash
npm install
npm run dev:all      # builds shared, then starts mock (:4100), API (:4000) and web (:3000)
```

`dev:all` runs all three servers in one terminal with `[mock]`/`[api]`/`[web]` labels; Ctrl-C stops
them all. To run them in separate terminals instead:

```bash
npm run dev:mock     # terminal 1: accounting mock on :4100
npm run dev:api      # terminal 2: API on :4000
npm run dev:web      # terminal 3: review UI on http://localhost:3000
```

Or everything in Docker:

```bash
docker compose up --build
```

Then drop the two files from `samples/` onto the upload page.

Handy scripts:

- `npm run verify` runs the full pre-commit check: typecheck, tests and both evals, stopping on the first failure.
- `npm run demo` clears demo data and starts all three servers (clean slate for a run).
- `npm run dev:all:seeded` / `npm run demo:seeded` start the stack with the API replaying the hand-written
  failure fixtures, for the guardrail demo.
- `npm run reset` clears demo data; `npm run dev:api:seeded` runs just the API on the failure fixtures.

No API key is needed: by default the API replays recorded model responses from `fixtures/llm` and
recorded embeddings from `fixtures/embeddings`. Copy `.env.example` to `.env` to change that; the API
and the eval scripts read it on start, and real environment variables override it.

| To do this | Set |
|---|---|
| Ask any question, extract any PDF | `LLM_MODE=live` and `ANTHROPIC_API_KEY` |
| Search your own uploads by meaning | `EMBEDDINGS_MODE=live` and `VOYAGE_API_KEY` (or `EMBEDDINGS_PROVIDER=openai` and `OPENAI_API_KEY`) |
| Keep vectors in Postgres | `DATABASE_URL` (docker compose starts `pgvector/pgvector` and sets it) |
| Keyword search only | `EMBEDDINGS_MODE=off` |

**Record real responses with a Claude subscription (no API key).** With Claude Code installed and
logged in, this runs the same prompt over the same page text through `claude -p` and saves the result
as fixtures:

```bash
npm run record:cc                  # uses Sonnet; add -- --model opus to try another
npm run eval                       # score the new recordings
```

The hand-written seeds are kept in `fixtures/seeded/llm` first. Replay them any time with
`FIXTURES_DIR=fixtures/seeded` to show the guardrails catching bad output. Fixtures recorded this way
are marked `"recordedVia": "claude-code"`. This path is for development and demos; production calls the API.

To use the API instead:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
LLM_MODE=record npm run dev:api   # calls Claude and saves each response as a fixture
LLM_MODE=live npm run dev:api     # calls Claude every time
```

## The demo, in five minutes

1. **Clean spec** (`spec-07-41-13-roof-panels.pdf`). Five items extracted from the bid schedule.
   The model also "found" box gutters that are nowhere in the document: the grounding check flags it
   as **ungrounded** and the source pane shows the quote cannot be found. One more item failed the
   schema and was rejected before anyone saw it. The snow guards are an alternate, so they are flagged
   and later left out of the base bid.
2. **Bad scan** (`scan-07-42-13-wall-panels.pdf`). Image-only, skewed and noisy. OCR runs twice (raw
   and denoised) and keeps the better one: 66% to 75% confidence. Thousands separators come out as
   periods (`8.200`), so those quantities are accepted but flagged as **OCR ambiguous**. Row W-3 is
   garbled and the model guessed 400 from "A00": the quantity check blocks it. Switch the source pane to
   **Page image**, read 460 off the scan, correct it with a note, approve.
3. **Search and ask.** In the search box, "corner trim gauge" finds the passage by its words. Press
   **Ask** on "How long is the finish warranty?" and the answer comes back with the quote behind it;
   click the quote to see it highlighted on the page. With `demo:seeded`, the same question replays a
   deliberately wrong answer ("25 years", quoting a passage that says 20) and it is shown as
   **could not be verified**, with the reason.
4. **Approve and send.** The estimate posts to the accounting mock, which randomly returns 503s,
   429s with `Retry-After`, and "lost" 504 responses after it has already committed. The client retries
   with the same idempotency key, so the timeline shows retries but accounting only ever has one
   estimate. The mock then sends a signed `estimate.posted` webhook, sometimes twice; the second copy is
   recognised and ignored.

## How it is put together

```mermaid
flowchart LR
  subgraph Web[Next.js review UI]
    U[Upload] --> R[Review table + source pane]
  end
  subgraph API[NestJS API]
    I[Ingest\npdftotext / pdftoppm + sharp + tesseract]
    X[Extraction provider\nAnthropic | record | replay]
    V[Validator\nzod + grounding + quantity checks]
    H[Hybrid search\nBM25 + embeddings, rank fusion]
    Q[Answer step\nClaude + quote and number checks]
    S[(JSON store\naudit trail)]
    C[Sage client\nidempotency, retry, backoff]
    W[Webhook endpoint\nHMAC verify + dedupe]
  end
  M[Accounting mock\nrate limits, 503s, lost responses,\nduplicate webhooks]
  P[(Postgres + pgvector\none vector per passage)]
  E[Embedding API\nVoyage or OpenAI]
  U --> I --> X --> V --> S
  I --> H
  H <--> P
  H --> E
  R -->|search, ask| H --> Q
  R <--> S
  R -->|approve + send| C --> M
  M -->|signed webhook| W --> S
```

| Path | What it does |
|---|---|
| `packages/shared` | Zod schemas and types shared by API, UI and mock. Single source of truth for an item. |
| `apps/api/src/ingestion` | Text layer first; pages with no text are rendered at 300 dpi, OCR'd raw and denoised, best confidence wins. |
| `apps/api/src/extraction/prompt.ts` | System prompt and tool schema (generated from the zod schema). `PROMPT_VERSION` is stored with every run. |
| `apps/api/src/extraction/providers.ts` | Claude provider (structured output through the `record_takeoff` tool), plus record/replay so tests and evals never hit the network. |
| `apps/api/src/extraction/validate.ts` | The deterministic layer: per-item schema validation, quote grounding, quantity-in-source, alternates, duplicates. |
| `apps/api/src/search/spec-search.ts` | Splits pages into passages at spec headings and schedule rows; BM25 keyword ranking with fuzzy OCR and abbreviation matching. |
| `apps/api/src/embeddings` | Embedding provider (Voyage or any OpenAI-compatible endpoint, with retries) plus record/replay, the same pattern as the LLM fixtures. |
| `apps/api/src/search/hybrid-search.ts` | Indexes passages, runs keyword and vector search, merges them with reciprocal rank fusion, and falls back to keyword with a stated reason. |
| `apps/api/src/search/vector-store.ts` | `PgVectorStore` (HNSW cosine index) and an in-memory store behind one interface. |
| `apps/api/src/answer` | Answer prompt and `record_answer` tool, provider with record/replay, and `verifyAnswer`: the code that decides whether an answer is shown as verified. |
| `apps/api/src/sync` | Accounting client (idempotency key, Retry-After, exponential backoff with jitter, no retries on 4xx) and webhook signature verification. |
| `apps/sage-mock` | A deliberately unreliable accounting API. Loosely modelled on how ERPs accept documents; **not** the real Sage Intacct API. |
| `apps/web` | Review UI: items table, flags, source pane with the quote highlighted, page image, editor with audit trail, sync timeline. |
| `evals/` | Golden expectations per document, search and answer questions, and the last report of each eval. |
| `fixtures/` | Recorded model responses (`llm/`, `llm/answers/`), recorded embeddings (`embeddings/`) and page text snapshots (`pages/`). |

## Design decisions worth talking about

- **The model proposes, code verifies.** Claude does the reading, but every item must quote the page
  verbatim, and code (not another model) checks that the quote exists and that the quantity appears in
  it. A wrong number either matches the source or gets blocked. No LLM-as-judge in the critical path.
- **Fail per item, not per document.** One malformed item is rejected with reasons; the rest survive.
- **Blocking vs advisory flags.** Ungrounded quotes and unsupported quantities block approval until the
  estimator corrects the item or writes down why it is right. Low OCR confidence, ambiguous separators,
  low model confidence, alternates and duplicates only draw attention.
- **The estimator's word is recorded, not overwritten.** Edits keep the model's original value, who
  changed it, when and why.
- **Never compute quantities in the model.** The prompt forbids it; the quantity check enforces it.
- **Recorded fixtures keyed by document hash + prompt version + model.** Change the prompt and every
  replay fails until you re-record, so a prompt tweak can't be "tested" against stale answers.
- **Hybrid retrieval, merged by rank.** Keyword search finds exact terms, item numbers and OCR-damaged
  words; embeddings find paraphrases ("guarantee" for "warranty"). BM25 scores and cosine similarities
  are not comparable, so the two lists are merged by position (reciprocal rank fusion), not by score.
- **Keyword ranking stays in the app, vectors go to Postgres.** The BM25 code tolerates OCR slips and
  abbreviations ("toamed" for "foamed", "galv" for "galvanized"), which plain Postgres full-text search
  does not. pgvector does what it is good at: nearest-neighbour search over an HNSW index.
- **Answers follow the extraction rule.** Claude must quote the passage; code checks the quote is in a
  retrieved passage and that every number in the answer appears in a quote. An answer that fails is
  shown as unverified with the reason. If nothing is retrieved, no model call is made.
- **Retrieved text is data, not instructions.** The answer prompt says so, and the checks hold either
  way: an injected instruction cannot make an invented quote pass.
- **Embeddings degrade, they do not break.** No key, API down or no recorded vector: search returns
  keyword results and says why.
- **Idempotency over hope.** The key is derived from the document and the approved lines, so the same
  takeoff always maps to the same estimate, and a changed takeoff gets a new one.
- **Verify, then parse, then dedupe** webhooks, and always 200 a duplicate so the sender stops retrying.

## Tests and evals

```bash
npm test        # unit + integration tests (API and mock)
npm run eval    # scores extraction against evals/golden, writes evals/report.md
npm run eval:search  # scores keyword and hybrid search against evals/search/questions.json
npm run eval:answers # runs search, answer and verification over evals/answers/questions.json
```

### Search and answers (RAG)

`npm run eval:search` scores the same questions twice and writes `evals/search-report.md`:

- **Keyword questions** use the document's own words. Recall@3 must stay at or above 80% for keyword
  search and for hybrid search, so adding embeddings can never cost an exact match.
- **Paraphrase questions** avoid the document's words on purpose. Keyword search finds none of them
  (measured, not assumed). Hybrid search is gated on them at 60% recall@3.

`npm run eval:answers` writes `evals/answers-report.md`. The number that matters is the same as for
extraction: **wrong answers returned as answered must be zero**. Two of the questions have no answer in
the documents, and the correct result for them is "not in the documents".

Hybrid search needs vectors, and CI must not need a key, so vectors are recorded once and replayed:

```bash
# .env: VOYAGE_API_KEY=...   (or EMBEDDINGS_PROVIDER=openai and OPENAI_API_KEY=...)
npm run record:embeddings     # embeds every passage and eval question, writes fixtures/embeddings/
npm run record:cc             # records extraction and answers with Claude Code (no API key)
npm run eval:search           # now reports hybrid next to keyword
npm run eval:answers          # now includes the question only embeddings can retrieve
```

Until `record:embeddings` has been run, both reports say that hybrid search was not measured and why;
nothing is estimated. The search report also prints the lowest similarity of a correct passage, which
is the ceiling for `VECTOR_MIN_SIMILARITY`.

The eval reports recall, raw precision and field accuracy, but the number that matters is **silent
errors**: wrong items with no blocking flag. It must be zero; the eval (and `npm test`) fails otherwise.
Current result on real Claude responses (recorded with `npm run record:cc`): recall 78%, precision 100%,
zero wrong items, zero silent errors. The two misses are scan rows with illegible quantities, which the
model skipped and named in its notes instead of guessing. See `evals/report.md`.

Evals use snapshotted page text so they are identical on every machine. Use
`npm run eval -- --live-ingest` to re-run OCR, or `--update-snapshots` to refresh the snapshots.

**Be upfront about this:** the fixtures in `fixtures/seeded/llm` were written by hand to exercise the
guardrails (one hallucinated item, one schema failure, one bad guess on a garbled row). `npm test` pins
the guardrails against those seeds. `fixtures/llm` holds real Claude responses recorded with
`npm run record:cc`; each file says how it was made (`"handWritten"`, `"recordedVia"`). Claude Code can't
set temperature, so a re-record may differ slightly.

The same goes for answers. `fixtures/seeded/llm/answers` holds three deliberate mistakes (a wrong number,
an invented quote, an answer to a question the document does not cover) and `npm test` pins that all three
come back unverified. The answers in `fixtures/llm/answers` start as hand-written seeds, and
`evals/answers-report.md` says so in bold until `npm run record:cc` replaces them with real model output.

## Known gaps and next steps

- **Manual items.** The model rightly skipped row E-1 (illegible quantity), but there is no way to add
  it by hand yet. Add `POST /documents/:id/items` with a required page reference.
- **Show resolved flags.** A corrected item still shows its original blocking flag; mark it resolved.
- **Vision for scans.** Send the page image to Claude alongside the OCR text for scanned pages, then
  keep the same quote and quantity checks against the OCR text.
- **Large documents.** Chunk by page or by spec section and merge; the provider already fails loudly
  on truncation (`max_tokens`) instead of returning a partial takeoff.
- **Postgres for documents.** Passage vectors are in Postgres already; documents and the audit trail are
  still a JSON file. `DocumentStore` is the only persistence boundary; move it to the same database.
- **Reranking.** Rank fusion can put a passage with one weak keyword match above the best semantic match.
  A reranker over the fused top 20 is the usual fix; add it when the eval shows it is needed.
- **Chunking for long prose.** Passages follow spec headings and schedule rows, which suits specs. A long
  article under one heading becomes one long passage; split those with overlap.
- **Real accounting API.** Replace the mock contract with the real Sage Intacct API (check their docs for
  auth, object model and rate limits) behind the same client interface.
- **Retrieval over past bids.** Search and answers work per document and across all uploaded documents
  (`GET /documents/search`, `POST /documents/ask`). Next: "find similar past projects" over approved
  takeoffs, and an answer eval that spans several bids.
