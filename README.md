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
    I --> Q["Spec search:<br/>passages + BM25"]
    Q --> R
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

No API key is needed: by default the API replays recorded model responses from `fixtures/llm`.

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
3. **Approve and send.** The estimate posts to the accounting mock, which randomly returns 503s,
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
    S[(JSON store\naudit trail)]
    C[Sage client\nidempotency, retry, backoff]
    W[Webhook endpoint\nHMAC verify + dedupe]
  end
  M[Accounting mock\nrate limits, 503s, lost responses,\nduplicate webhooks]
  U --> I --> X --> V --> S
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
| `apps/api/src/sync` | Accounting client (idempotency key, Retry-After, exponential backoff with jitter, no retries on 4xx) and webhook signature verification. |
| `apps/sage-mock` | A deliberately unreliable accounting API. Loosely modelled on how ERPs accept documents; **not** the real Sage Intacct API. |
| `apps/web` | Review UI: items table, flags, source pane with the quote highlighted, page image, editor with audit trail, sync timeline. |
| `evals/` | Golden expectations per document and the last eval report. |
| `fixtures/` | Recorded model responses (`llm/`) and page text snapshots (`pages/`). |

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
- **Idempotency over hope.** The key is derived from the document and the approved lines, so the same
  takeoff always maps to the same estimate, and a changed takeoff gets a new one.
- **Verify, then parse, then dedupe** webhooks, and always 200 a duplicate so the sender stops retrying.

## Tests and evals

```bash
npm test        # unit + integration tests (API and mock)
npm run eval    # scores extraction against evals/golden, writes evals/report.md
npm run eval:search  # scores spec search against evals/search/questions.json
```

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

## Known gaps and next steps

- **Manual items.** The model rightly skipped row E-1 (illegible quantity), but there is no way to add
  it by hand yet. Add `POST /documents/:id/items` with a required page reference.
- **Show resolved flags.** A corrected item still shows its original blocking flag; mark it resolved.
- **Vision for scans.** Send the page image to Claude alongside the OCR text for scanned pages, then
  keep the same quote and quantity checks against the OCR text.
- **Large documents.** Chunk by page or by spec section and merge; the provider already fails loudly
  on truncation (`max_tokens`) instead of returning a partial takeoff.
- **Postgres.** `DocumentStore` is the only persistence boundary; swap the JSON file for Postgres.
- **Real accounting API.** Replace the mock contract with the real Sage Intacct API (check their docs for
  auth, object model and rate limits) behind the same client interface.
- **Retrieval over past bids.** Keyword spec search is built and measured (`npm run eval:search`: the right passage ranked first for all 14 keyword questions, including abbreviations like "Gal" and "alum", and 0 of 2 paraphrases found, because it matches words, not meaning). Next: embeddings for paraphrases (hybrid search), "find similar past projects" over approved takeoffs, and answers written from retrieved passages with quotes checked by the same grounding code as extraction.
