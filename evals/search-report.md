# Spec search eval: PASS

| Search | Keyword questions recall@3 | MRR | Paraphrase questions recall@3 |
|---|---|---|---|
| Keyword only (BM25) | 100% (min 80%) | 1.00 | 0% (not gated) |
| Hybrid | not measured | - | not measured |

Hybrid search was not measured: no recorded embeddings for voyage-4 (512d). Record them with `npm run record:embeddings`.

| Question | Kind | Keyword rank | Hybrid rank | Similarity | Top keyword hit |
|---|---|---|---|---|---|
| What gauge are the standing seam roof panels? | keyword | 1 | - | - | spec-07-41-13-roof-panels.pdf p2: 2.1 STANDING SEAM ROOF PANELS. 24 gauge Galvalume coated steel, 16 in. wide pane |
| What is the parapet counterflashing made of? | keyword | 1 | - | - | spec-07-41-13-roof-panels.pdf p3: F-1 07 62 00 Parapet counterflashing, 16 oz Copper - Natural 420 LF |
| Is the snow guard alternate in the base bid? | keyword | 1 | - | - | spec-07-41-13-roof-panels.pdf p3: ALT-2 07 72 53 Alternate No. 2: pad-style snow guards (NOT |
| How long is the finish warranty? | keyword | 1 | - | - | spec-07-41-13-roof-panels.pdf p1: 1.4 WARRANTY. Manufacturer's 20 year finish warranty and installer's 2 year work |
| What submittals are required? | keyword | 1 | - | - | spec-07-41-13-roof-panels.pdf p1: 1.3 SUBMITTALS. Submit shop drawings showing panel layout, seam details and fast |
| How many LF of ridge cap? | keyword | 1 | - | - | spec-07-41-13-roof-panels.pdf p3: R-2 07 41 13 Panel ridge cap Galvalume steel 24 PVDF Zinc Gray 310 LF |
| Who has to verify the bid quantities? | keyword | 1 | - | - | spec-07-41-13-roof-panels.pdf p3: PART 3 - BID QUANTITY SCHEDULE |
| What color is the roof panel finish? | keyword | 1 | - | - | spec-07-41-13-roof-panels.pdf p2: 2.1 STANDING SEAM ROOF PANELS. 24 gauge Galvalume coated steel, 16 in. wide pane |
| How thick are the insulated wall panels? | keyword | 1 | - | - | scan-07-42-13-wall-panels.pdf p1: 2.1 INSULATED METAL WALL PANELS. 3 in. thick toamed-insulation-core panels with  |
| What finish do the ACM rainscreen panels have? | keyword | 1 | - | - | scan-07-42-13-wall-panels.pdf p1: 22 ACM RAINSCREEN. 4 mm aluminum composite material panels, route and return, fi |
| What gauge is the corner trim? | keyword | 1 | - | - | scan-07-42-13-wall-panels.pdf p1: 2.3 TRIM. Outside and inside corner trim, 24 gauge galvanized steel, finish to m |
| Entrance canopy fascia | keyword | 1 | - | - | scan-07-42-13-wall-panels.pdf p1: E1 [074213 | Ervance canopy fascia 0063in | AUminum ij -__ Clear anode” _|* EA |
| Gal | keyword | 1 | - | - | scan-07-42-13-wall-panels.pdf p1: 2.3 TRIM. Outside and inside corner trim, 24 gauge galvanized steel, finish to m |
| alum | keyword | 1 | - | - | scan-07-42-13-wall-panels.pdf p1: 22 ACM RAINSCREEN. 4 mm aluminum composite material panels, route and return, fi |
| How long is the guarantee? | paraphrase | not found | - | - | spec-07-41-13-roof-panels.pdf p1: 1.3 SUBMITTALS. Submit shop drawings showing panel layout, seam details and fast |
| Who checks the amounts? | paraphrase | not found | - | - | - |
| What paperwork do we have to send in before fabrication? | paraphrase | not found | - | - | spec-07-41-13-roof-panels.pdf p3: END OF SECTION 07 41 13 |
| What keeps ice from sliding off the roof? | paraphrase | not found | - | - | spec-07-41-13-roof-panels.pdf p3: PART 3 - BID QUANTITY SCHEDULE |
| Can we rely on the listed amounts? | paraphrase | not found | - | - | scan-07-42-13-wall-panels.pdf p1: E1 [074213 | Ervance canopy fascia 0063in | AUminum ij -__ Clear anode” _|* EA |
| What is left out of the main offer? | paraphrase | not found | - | - | scan-07-42-13-wall-panels.pdf p1: 2.3 TRIM. Outside and inside corner trim, 24 gauge galvanized steel, finish to m |
| What coating is specified? | paraphrase | not found | - | - | - |
| How deep is the cladding? | paraphrase | not found | - | - | - |
| What shade is the cladding? | paraphrase | not found | - | - | - |

Keyword search matches words, not meaning, so it misses paraphrases ("guarantee" for "warranty"). Hybrid search adds embeddings and merges the two rankings by reciprocal rank fusion.
