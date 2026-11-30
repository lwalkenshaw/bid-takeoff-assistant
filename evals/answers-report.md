# Answer eval: PASS

Correct: 7/7 (100%, min 80%) · Wrong answers returned as answered: 0 (max 0)
Retrieval: keyword (hybrid not available: no recorded embeddings for voyage-4 (512d). Record them with `npm run record:embeddings`) · Model: claude-sonnet-5-5 via replay:fixtures

**7 of the replayed answers are hand-written seeds, not model output.** They prove the pipeline and its checks, not the model. Record real answers with `npm run record:cc` (or LLM_MODE=record) and run this again.

| Question | Document | Expected | Got | Verdict | Detail |
|---|---|---|---|---|---|
| How long is the finish warranty? | spec-07-41-13-roof-panels.pdf | answered | answered | correct | Cited p1 |
| What gauge are the standing seam roof panels? | spec-07-41-13-roof-panels.pdf | answered | answered | correct | Cited p2 |
| Is the snow guard alternate in the base bid? | spec-07-41-13-roof-panels.pdf | answered | answered | correct | Cited p2 |
| How many LF of ridge cap? | spec-07-41-13-roof-panels.pdf | answered | answered | correct | Cited p3 |
| How thick are the insulated wall panels? | scan-07-42-13-wall-panels.pdf | answered | answered | correct | Cited p1 |
| How long is the guarantee? | spec-07-41-13-roof-panels.pdf | answered | - | skipped | Needs embeddings to retrieve the passage |
| What is the fire rating of the roof panels? | spec-07-41-13-roof-panels.pdf | not_in_documents | not_in_documents | correct | Declined, as it should |
| Who is the wall panel manufacturer? | scan-07-42-13-wall-panels.pdf | not_in_documents | not_in_documents | correct | Declined, as it should |

Verdicts: correct; missed (declined or flagged a good answer: costs time); caught (a bad answer, flagged as unverified); wrong (a bad answer returned as answered: must be 0); skipped (needs embeddings).
