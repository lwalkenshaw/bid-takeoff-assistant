# Extraction eval: PASS

Recall 78% (min 75%) · raw precision 78% · field accuracy 100%
Wrong items caught by guardrails: 2 · silent errors: 0 (must be 0) · false alarms: 0

## Roof panels spec (clean vector PDF)

| Item | Verdict | Flags |
|---|---|---|
| R-1 Standing seam roof panels, 2 in. seam (12450 SF) | correct | - |
| R-2 Panel ridge cap (310 LF) | correct | - |
| R-3 Eave trim with continuous cleat (640 LF) | correct | - |
| F-1 Parapet counterflashing, 16 oz (420 LF) | correct | - |
| ALT-2 Pad-style snow guards (Alternate No. 2) (85 EA) | correct | ALTERNATE |
| ? Box gutter, 6 in., with downspouts (280 LF) | WRONG, caught by guardrails | UNGROUNDED |

Rejected by schema validation: 1

## Wall panels spec (bad scan, image only)

| Item | Verdict | Flags |
|---|---|---|
| W-1 Insulated metal wall panels, 3 in. (8200 SF) | correct | QTY_OCR_AMBIGUOUS, LOW_OCR_CONFIDENCE |
| W-2 ACM rainscreen panels, 4 mm (2350 SF) | correct | QTY_OCR_AMBIGUOUS, LOW_OCR_CONFIDENCE |
| W-3 Panel corner trim (400 LF) | WRONG, caught by guardrails | QTY_NOT_IN_SOURCE, LOW_OCR_CONFIDENCE, LOW_MODEL_CONFIDENCE |

Missed: W-3 Panel corner trim; E-1 Entrance canopy fascia, 0.063 in.
