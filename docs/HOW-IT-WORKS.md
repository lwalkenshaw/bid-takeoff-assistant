# How it works, in plain words

This is the short, non-technical version. For setup and commands, see the [README](../README.md).

## What it is

Estimators at a sheet metal contractor spend hours reading bid documents and writing down every
quantity: square feet of roof panels, linear feet of trim, how many snow guards. This tool reads the
document, proposes those line items, and lets the estimator check and approve them before they go
to accounting.

It is built on one rule:

> **The model proposes each line item with a page and an exact quote as proof. Code checks the
> proof. Anything code can't confirm, an estimator decides.**

The AI never gets the last word on a number. A person does.

## The flow

```mermaid
flowchart TD
    A["Estimator uploads a bid PDF"] --> B{"Does the PDF have real text?"}
    B -- "Yes" --> C["Read the text directly"]
    B -- "No, it's a scan" --> D["Clean up the image and run OCR twice,<br/>keep the better reading"]
    C --> E["Claude proposes line items.<br/>Each one gives a page number<br/>and an exact quote as proof"]
    D --> E
    E --> F{"Code checks every item"}
    F -- "Proof doesn't hold up" --> G["Blocked: the estimator must<br/>fix it or write down why"]
    F -- "Something worth a look" --> H["Flagged as a warning"]
    F -- "All checks pass" --> I["Ready"]
    G --> J["Estimator reviews each item<br/>next to the highlighted source page"]
    H --> J
    I --> J
    J --> K["Estimator approves the takeoff"]
    K --> L["Sent to accounting.<br/>Safe to retry: never creates a duplicate"]
    L --> M["Accounting confirms with a signed message"]
```

## What the code checks

For every line item the AI proposes, code (not another AI) asks:

| Check | If it fails | Blocks approval? |
|---|---|---|
| Is the item complete and in the right shape? | Rejected and listed separately | Never shown for approval |
| Is the quote really on that page? | "Quote not found": the AI may have invented it | **Yes** |
| Is the quantity really in the quote? | The AI may have guessed or changed the number | **Yes** |
| Is the quantity followed by its unit (LF, SF, EA)? | It may be another number from the row, like the gauge | **Yes** |
| Did the number only match after reading "8.200" as 8,200 on a scan? | Flagged so a person confirms it | No |
| Is the scan poor, or was the AI unsure? | Flagged for attention | No |
| Does it look like a duplicate? | Flagged for attention | No |
| Is it an alternate (optional, priced separately)? | Flagged, and left out of the base bid | No |

**Blocking** means the estimator can't approve the item until they correct it or write a reason.
Every change keeps the AI's original value, so there's always a record of what was changed and why.

## A real example

On the scanned sample, one row is unreadable. The quantity cell came out of OCR as `A00`.

- **What the real AI did:** skipped the row and wrote a note: the quantity is garbled, check the
  original scan. That's the right behaviour.
- **What happens if an AI guesses 400 anyway** (tested on purpose): its quote is genuinely on the
  page, but the number 400 isn't in it. Code blocks the item. The estimator looks at the page image,
  reads 460, and corrects it.

## Searching a document, and asking it questions

Each document has a search box. Type a question like "corner trim gauge" and it shows the passages
most likely to answer it. Click one and the page opens with that passage highlighted.

Search works two ways at once:

- **By words.** "Gal" finds "Galvalume", and an OCR typo like "toamed" still finds "foamed".
- **By meaning.** "How long is the guarantee?" finds the section that only says "warranty". This
  uses an embedding model, which turns each passage into a list of numbers so that passages with a
  similar meaning sit close together. Those numbers are stored in a database built for this.

The two result lists are merged, so a passage found both ways comes first. If the meaning search is
not available (no key, service down), you still get the word matches, and the screen says so.

```mermaid
flowchart LR
    Q["Estimator types a question"] --> W["Keep the meaningful words:<br/>corner, trim, gauge"]
    P["Document split into passages:<br/>headings, articles, schedule rows"] --> S
    W --> S["Score each passage.<br/>Rare words count more,<br/>OCR typos and abbreviations still match"]
    S --> R["Best passages, each with its page"]
    R --> H["Click: the page opens<br/>with the passage highlighted"]
```

Press **Ask** instead of Search and the AI answers in a sentence, using only the passages that were
found. This is what's called RAG (retrieval-augmented generation). It follows the same rule as line
items: the AI must give an exact quote, and code checks it.

```mermaid
flowchart LR
    Q["Estimator asks a question"] --> S["Search finds the best passages"]
    S --> N{"Anything found?"}
    N -- "No" --> X["'Not in this document'.<br/>The AI is not even asked"]
    N -- "Yes" --> A["Claude answers from those passages only,<br/>with an exact quote as proof"]
    A --> C{"Code checks:<br/>is the quote really in a passage?<br/>is every number in the quote?"}
    C -- "Yes" --> OK["Answer shown, quote clickable"]
    C -- "No" --> U["Shown as 'could not be verified',<br/>with the reason"]
    A -- "Claude says the passages<br/>don't answer it" --> X
```

Saying "not in this document" is treated as a correct result, not a failure. Two of the test
questions have no answer in the samples, to prove the tool declines instead of guessing.

## How we know it works

```mermaid
flowchart LR
    G["Answer keys:<br/>the items and passages<br/>a careful estimator would find"] --> T["Every change to the code"]
    T --> C["Automatic checks on GitHub<br/>run on every push"]
    C --> P{"Any wrong item<br/>that wasn't blocked?"}
    P -- "Yes" --> F["Build fails, the change can't ship"]
    P -- "No" --> OK["Pass"]
```

- **Extraction:** an answer key lists the items each sample document should produce. The most
  important number is wrong items that slipped through without being blocked. It must be zero, or
  the build fails. Some test answers contain deliberate mistakes, to prove the checks catch them.
- **Search:** a set of questions with the page and text that must come back in the top 3. Some use
  the document's own words. Others are reworded on purpose ("guarantee" for "warranty"): word search
  finds none of those, which is the measured reason meaning search was added.
- **Answers:** questions with the expected answer and the passage it must quote, plus questions the
  documents can't answer. A wrong answer shown as verified must never happen, or the build fails.
  Some test answers contain deliberate mistakes here too.
- **Current results** on the two sample documents: every item the AI proposed was correct, two
  unreadable rows were skipped (correctly), and every search question that uses the document's
  wording found the right passage first.

The honest caveat: the samples are small and fictional (2 documents, 9 line items). They prove the
checks work. Accuracy on real bids would be measured by running alongside real estimators first.

## What it doesn't do yet

- Measure quantities from drawings. It reads quantities that are printed, in specs and schedules.
- Notice a line item the AI missed entirely. There's nothing to flag, so this needs a separate check.
- Check material, gauge and finish against the document (only quantities, units and alternates).
- Add a line item by hand, for rows the AI rightly skipped.
- Connect to the real Sage Intacct. It talks to a test server that behaves like an unreliable
  accounting system, with timeouts, rate limits and lost responses.
- Answer questions that need several documents put together, or any arithmetic.
- Search uploads by meaning without an embedding key. Out of the box, meaning search only replays
  what was recorded for the two samples.
