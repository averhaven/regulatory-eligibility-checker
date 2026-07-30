# Implementation plan

Tracks decisions and milestones for the EU regulatory eligibility checker (CLP/GHS
labeling + EU sale eligibility). See
[ARCHITECTURE.md](ARCHITECTURE.md) for the system design these milestones implement.

## Decisions

Resolved:

- **Hazard classes for v1**: acute toxicity + skin/eye corrosion + CMR. Three distinct
  calculation shapes (ATE-weighted, straight additivity, single-substance threshold)
  without M-factor weighting. Aquatic toxicity (M-factor-weighted) is a later addition.
- **LLM provider**: OpenRouter, model `poolside/laguna-xs-2.1` (verified present in
  OpenRouter's catalogue 2026-07-30, alongside a `:free` variant; written elsewhere as
  `openrouter/poolside/laguna-xs-2.1`, where `openrouter/` is the AI-SDK provider prefix
  rather than part of the model id), used for the ambiguity-resolution step only. Note that
  OpenRouter publishes **no embedding models**, so embeddings come from elsewhere — see
  "Embeddings provider" below.
- **CLP reference dataset**: two separate datasets, not one. (1) A small hand-authored
  fixture set (`src/data/clp-reference/fixtures/dataset.ts`) covering the substances used in the
  mock formulations, for fast Vitest engine coverage — labeled as a fixture, not verified
  against a primary source. (2) A real reference dataset ingested from ECHA's Annex VI
  Excel export (see ARCHITECTURE.md's "Reference data: sourcing, authority, and
  versioning"), which is what the application actually runs real formulations against. See
  the correction under Milestone 2 below — (1) was originally mislabeled as if it were (2).
- **Vendored Annex VI artifact location**: commit both the downloaded Excel export
  (`src/data/clp-reference/ingestion/annex_vi_clp_table_atp23_en.xlsx`) and the generated dataset it
  produces (`src/data/clp-reference/generated/annex-vi-data.json` +
  `generated/annex-vi.ts`). Reproducibility (a verdict traces to a specific committed ATP
  snapshot, no build-time re-ingestion needed to run tests) outweighs the ~2MB repo cost for
  a demo project. No separate download/fetch script was built — the xlsx was manually
  vendored (downloaded once, placed in the repo); the ingestion script's job starts from
  that file already being present and only records provenance (ATP version, retrieval/
  ingestion date), not acquisition. A live-lookup alternative (e.g. an MCP against ECHA
  CHEM) is a deliberately deferred future add-on, not required for the demo.
- **What "eligible" means (the final OK/not-OK verdict)**: not derived from the 3 CLP
  hazard-class verdicts (those are classification/labelling outputs, not authorisation
  cut-offs). It's driven by Reg. (EU) 2023/574's Annex, the implementing rules for Art. 27
  of Reg. (EC) 1107/2009: a co-formulant "is or has to be classified as" CMR Category 1A/1B
  is unacceptable for inclusion in a plant protection product outright, regardless of its
  concentration — a ban on the substance's own CLP classification, not a concentration-
  weighted mixture threshold. This is a genuinely different mechanism from CLP Annex I's
  concentration-limit/ATEmix math (already built, see Milestone 2) — that math decides
  whether the _finished formulation_ itself must carry a hazard label; this decides whether
  a _co-formulant substance_ may be used at all. v1 implements only points 1-3 of the
  Annex's 10 criteria (CMR 1A/1B) — see the TODO below for points 4-10. (See Milestone 3.)
- **Vector store for RAG**: local/embedded store (no external service to stand up) —
  `@mastra/libsql`'s `LibSQLVector`, a file-backed SQLite database.
- **Retrieval strategy for the guidance corpus (Milestone 5)**: hybrid, not pure vector
  search. Two tool shapes on the same agent, which chooses between them. (1) _Addressed
  lookup_ for material the matcher already hands over a key for — note codes and index
  numbers. When `relevantNoteCode` fires, the agent needs Note B specifically, and a
  similarity search can return Note D with no upside traded for that risk; measured against
  the real dataset, 1,036 of 3,740 entries carry note codes drawn from a closed set of 27,
  and all 138 grouping-entry index numbers are known exactly. (2) _Vector search_ over the
  long-form guidance (~700 pages of CLP Criteria Parts 1 and 3), where a question like "how
  does an SCL apply when a substance arrives via two formulants" has no lookup key at all.
  This is a retrieval-accuracy decision, not a reduce-the-LLM decision — the agent calls
  every tool and makes every judgment either way.
- **What the agent returns (Milestones 5-6)**: resolved _reference data_, never an authored
  verdict.
  The agent's output is a `ClpReferenceEntry` plus citations ("this declaration is
  chlorpyrifos, CAS 2921-88-2, per §X of document Y"), which is then fed back through the
  same deterministic classifiers built in Milestone 2. The LLM decides what the substance
  is and which rule applies; it never decides what the number is. This is what lets the
  agent do genuine regulatory judgment without violating the "never an LLM-asserted number"
  invariant — and it is why the finished deterministic engine is an asset to the agent
  layer rather than something the agent competes with.
- **Where the human reviews (Milestone 6)**: at the end, on the finished verdict — not
  per-resolution, mid-workflow. An earlier draft had the workflow `suspend()` on each ambiguous
  substance so a reviewer approved that resolution in isolation before it reached the
  classifiers; `fieldclearGranular` alone would mean several suspend/resume cycles before any
  verdict existed. End-of-run review is better here for a reason specific to this codebase: the
  classifiers are pure functions, so a rejected resolution costs one recompute — milliseconds —
  and the reviewer gets to see what a resolution actually _did_ to the verdict, which is far
  more informative than approving "this declaration is chlorpyrifos" with no consequences
  visible. `suspend()`/`resume()` is still the mechanism, invoked once at the end.

  This does not weaken the "never an LLM-asserted number" invariant, but it does require
  stating the invariant more precisely: the LLM never _authors_ the verdict (numbers come from
  pure functions, rulings from cited clauses), and the finished verdict is not trusted until a
  named human signs off. "The agent never produces the verdict" and "the human reviews the
  verdict the agent contributed to" are both true and easy to read as contradictory — see
  ARCHITECTURE.md's agent-architecture section.

- **Accuracy over cost (Milestones 6, 8)**: every ambiguous substance goes to the agent,
  including the 742 entries that fire `missingScl` and nothing else. Skipping the document check
  on cases where the generic limit "obviously" applies does not save work, it relocates it: if
  the agent does not go and read the guidance, the human reviewer has to, which defeats the
  purpose of the application. Cost is therefore not a design constraint here; reviewer time is.
  This reframes Milestone 8's metric — the headline number is not tokens saved on the clean
  path but whether a citation spares a reviewer from opening a 700-page PDF.
- **Guidance corpus source set (Milestone 5)**: four documents, picked one per ambiguity
  reason code rather than by corpus size. Which document answers which reason code:

  | Reason code        | The reviewer's question                        | Source                            |
  | ------------------ | ---------------------------------------------- | --------------------------------- |
  | `relevantNoteCode` | "what does Note B mean for this row?"          | Consolidated CLP, Annex VI Part 1 |
  | `groupingEntry`    | "does this group entry cover my substance?"    | Consolidated CLP, Annex VI Part 1 |
  | `missingScl`       | "does the generic limit apply correctly here?" | CLP Criteria Part 3 + Annex I     |
  | `synonymMismatch`  | "what substance is 'Dursban Technical'?"       | Naming guidance + ECHA CHEM API   |

  Note that substance _identity_ is never resolved from the regulation text — that comes from
  the naming guidance and the ECHA CHEM naming API. The 27MB consolidated text earns its place
  solely because it is the only source where the note definitions themselves exist.

  - _Consolidated CLP Reg. (EC) 1272/2008, Annex VI Part 1 + Annex I §1.5/3.x_ — the note
    code definitions (A–X, 1–12), index-number decoding, and group-entry rules. Fetched from
    the EU Publications Office Cellar (CELEX `02008R1272-20260501`), which is scriptable and
    verified reachable — unlike EUR-Lex's own front end, which is WAF-gated. Verified
    2026-07-30: this is a single ~27MB **XHTML** document (there is no PDF variant), so it
    needs its own extraction path distinct from the PDF sources below, and `page` is not a
    usable citation anchor for it. Annex VI Table 3 itself is deliberately **excluded** from
    extraction — see "Cellar extraction scope" below.
  - _Guidance on the Application of the CLP Criteria, Part 1_ — general principles and worked
    examples.
  - _Guidance on the Application of the CLP Criteria, Part 3_ — health hazards, including the
    SCL-setting principles behind `missingScl`.
  - _Guidance for identification and naming of substances under REACH and CLP_ —
    mono-constituent/multi-constituent/UVCB naming, for `synonymMismatch`.

  **The three ECHA documents' versions are not yet verified.** Earlier drafts of this decision
  asserted Parts 1/3 at v5.0, the naming guidance at v3.0, and a November 2024 five-way split
  of the formerly monolithic guidance. None of that has been observed — the WAF (below) blocked
  every attempt to fetch them — and it cannot be reconciled with Milestone 2's claim that the
  engine was validated against **v6.0** §3.1.5.3. Per this project's provenance discipline
  those numbers are recorded here as unverified guesses, to be replaced with observed versions
  during acquisition; the §3.1.5.3 worked examples must also be re-located in whatever edition
  actually arrives.

- **Guidance document acquisition (Milestone 5)**: manual, one-time download, not a
  headless fetch. Every `echa.europa.eu` guidance PDF returns HTTP 403 behind an Azure WAF
  challenge — not a captcha, no puzzle to solve; a real browser session clears it
  transparently, so the 3 ECHA PDFs are downloaded by hand once and committed, the same as
  the vendored Annex VI xlsx. sha256 is recorded per file; since ECHA reuses the same URL
  across document versions, a changed sha256 on a later check means a new document version
  and must fail loudly rather than silently re-ingest.

  The one scriptable source, verified working 2026-07-30:

  ```
  curl -sL "https://publications.europa.eu/resource/celex/02008R1272-20260501" \
    -H "Accept: application/xhtml+xml" -H "Accept-Language: eng"
  ```

  The `Accept-Language` header is required — without it Cellar returns HTTP 400 ("Invalid
  content type CONTENT_STREAM for WORK without language"), and `Accept: application/pdf`
  404s. It resolves to `cellar:6152194b-4379-11f1-8095-01aa75ed71a1`, ~27MB, sha256
  `161d4010352e00b79b6b76ee21f30388bf13e72261e158f88446345105f1aa81`, self-identifying as
  `32008R1272 — EN — 01.05.2026 — 030.001`.

- **Cellar extraction scope (Milestone 5)**: extract the articles and annex _prose_, but hard-
  exclude Annex VI Table 3's rows, with the exclusion enforced in the extractor and its
  skipped-row count logged. Table 3 is already ingested as the `generated/` tier; chunking it
  again as prose would put a second, unverified copy of legally binding classification data in
  the vector store, which the agent could then cite in preference to the deterministic dataset.
  That is precisely the tier-blurring the architecture forbids. Everything else stays in —
  notably Article 10, which defines specific concentration limits and is directly relevant to
  `missingScl`.

- **Annex VI edition alignment (Milestone 5)**: the spreadsheet says _which_ notes a substance
  carries (ATP23, `generated/`); the regulation text says what those notes _mean_ (consolidated
  CLP). They are separate downloads on separate release schedules, and note wording does get
  amended — so quoting one edition's definition to explain another edition's row is a real
  failure mode. Corpus ingestion therefore compares the regulation text's edition against the
  dataset's ATP number and **refuses to build** if they differ, forcing a matching pair to be
  downloaded. Same spirit as the changed-sha256 rule above: fail loudly rather than produce
  quietly mismatched citations. (The consolidated text fetched above incorporates amending acts
  including 2024/197, 2024/2564 and 2024/2865 — whether that set corresponds to ATP23 is itself
  one of the things this check has to establish.)

- **Guidance corpus vendoring (Milestone 5)**: commit the acquired source documents _and_ the
  extracted chunk JSON; gitignore the LibSQL vector database and rebuild it locally from the
  committed chunks. This mirrors the Annex VI precedent exactly (vendor the source artifact,
  commit the generated output) and keeps a large binary that churns on every re-ingest out of
  git, while still letting CI validate citations against committed chunks. Consequence: a
  fresh clone can run `guidance:query` after one local rebuild step, without needing to get
  past the WAF itself.

- **Embeddings provider (Milestone 5)**: a local, in-process embedding model (e.g. BGE-small
  via fastembed/transformers) — no API key, no per-run cost, and CI can rebuild the vector DB
  offline. This is forced rather than preferred: OpenRouter, the provider chosen for the agent,
  publishes 367 models and **zero** embedding models (verified 2026-07-30), so it cannot supply
  a vector at all. Embedding quality is the acceptable trade here for the same reason the
  retrieval strategy is hybrid — the precision-critical lookups (`lookupNote`,
  `lookupIndexEntry`) are addressed, not similarity-based, so a smaller embedder degrades only
  the open-ended `searchGuidance` path.
- **Formulant composition depth**: declared composition only (no below-SDS-threshold
  trace-impurity layer). Optionally mix in a small subset of formulants modeled as
  "own-manufactured" (fuller internal spec) during dataset design at Milestone 1, if that
  turns out to add a useful test case — not required.
- **Milestone 1 scaffolding**: plain TypeScript (package.json/tsconfig/ESLint/Prettier/
  Vitest) — no Mastra dependency yet. Mastra's Tool/Agent/Workflow/RAG primitives don't
  appear until Milestone 2+ (loader/engine), Milestone 5 (RAG), Milestone 6 (agent step),
  and Milestone 7 (workflow orchestration), so introducing it now would sit unused.

- **Substance matcher's "missing SCL" ambiguity reason scope (Milestone 4)**: CMR
  classifications only, not skin/eye. Most Annex VI entries lack an SCL at all — SCLs are
  the exception, not the rule — and skin/eye's GCL fallback is already fully deterministic
  (Milestone 2's `classifySkinEyeCorrosion`), so flagging it there too would mark most of
  the real 3,740-entry dataset ambiguous and defeat the point of a clean/ambiguous split.
  The one designed mock case for this reason code (formaldehyde) is CMR-shaped anyway.
- **Mock dataset size**: went smaller than the original 5-8/15-25 proposal — 4
  formulations, 11 distinct formulants (reused across formulations), 14 distinct real
  substances (4 acute toxicity, 5 skin/eye corrosion — sulfuric acid, acetic acid, sodium
  hydroxide, potassium hydroxide, phosphoric acid — 2 CMR — formaldehyde, boric acid — 3
  hazard-irrelevant controls), 4 of 14 substances (~29%) on the ambiguous path. Rationale: Milestone 1 and
  Milestone 2 are meant to be built in a tight loop and the mock data shape is expected to
  shift once the summation engine exists; and the ambiguous-path cases can't be verified
  as correctly ambiguous until Milestone 4's matcher exists to run against them. Building
  a large dataset now would mean redoing speculative work. Milestone 4 confirmed each of the
  4 designed ambiguous cases produces its intended reason code against the real dataset (see
  the "against the real Annex VI dataset" describe block in
  `src/engine/matcher/substance-matcher.test.ts`) — **TODO: still expand the dataset size**
  itself at Milestone 8 (eval suite is the natural home for broader adversarial/edge-case
  fixture coverage).

Still open — confirm when the relevant milestone starts:

- **TODO: co-formulant eligibility ban, points 4-10 of Reg. (EU) 2023/574's Annex.**
  `src/engine/eligibility/co-formulant-eligibility.ts` (Milestone 3) implements only points 1-3 (CMR
  1A/1B). The remaining points need reference data this project doesn't ingest yet: POPs
  Annexes I-V (point 4), the REACH Article 59(1) SVHC candidate list (point 5), REACH Annex
  XVII restrictions (point 9), Reg. 528/2012 biocidal-product-type-6 decisions (points 6-8),
  and 1107/2009 Annex II's broader active-substance approval criteria (point 10, catch-all).
  Each is its own dataset-sourcing problem on the scale of Milestone 2.5's Annex VI
  ingestion.
- **TODO: implement the 1107/2009 Annex III unintentional-impurity exemption in
  `co-formulant-eligibility.ts`.** Real EU law (Annex III as amended by Reg. (EU) 2021/383)
  exempts a banned co-formulant present below 0.1% w/w by default, or below its own CLP
  specific concentration limit (SCL) if one exists (e.g. boric acid's real 5.5% SCL) — the
  ban only bites above that floor. The current implementation bans on any nonzero declared
  concentration, which is stricter than the real rule. Correction to an earlier note here:
  this was previously dismissed as "not applicable to v1's declared-composition-only scope,"
  reasoning that turned out to be wrong — the exemption text is scoped to "unintentional"
  impurities, but a real SDS (which this project's declared-composition model stands in
  for) doesn't disclose a CMR ingredient by name below ~0.1% w/w regardless of whether its
  presence is intentional or incidental (same threshold, REACH Annex II/CLP Article 18
  Section 3 disclosure rules), so there's no real-world data source that could distinguish
  "intentional trace addition" from "unintentional impurity" in the first place. Applying
  the concentration floor uniformly, regardless of stated intent, is therefore the correct
  v1 behavior, not a skippable edge case. Needs a new flat-0.1%-or-SCL constant, distinct
  from `classifyCmr`'s existing GCL table in `cmr.ts` (a different, unrelated CLP Annex I
  mixture-classification limit — e.g. 0.3%/3.0% for reproductive toxicity 1A/1B/2, not
  0.1%).
- ~~**TODO: known-safe substance allowlist (Milestone 4.5).**~~ Done — see Milestone 4.5
  below. A curated, provenance-tracked allowlist (`src/data/known-safe/`, seeded with water,
  glycerol, kaolin) is now consulted by `buildSubstanceMatcher` after an Annex VI miss, before
  flagging `synonymMismatch`, resolving those substances as confirmed-clean known-safe matches
  instead of escalating.
- ~~**PDF source set**: name the specific ECHA guidance documents to ingest.~~ Resolved —
  see "Guidance corpus source set (Milestone 5)" under Resolved above. The guess recorded
  here was right on one point: the note-code _reference letters/numbers_ captured by
  Milestone 2.5's ingestion (`ClpReferenceEntry.noteCodes`) have their _meaning_ defined in
  CLP Annex VI Part 1, not in the general mixtures guidance, so Annex VI Part 1 is in the
  source set — and it turns out to be the one document that needs no manual acquisition at
  all, since the Cellar endpoint serving it is scriptable while ECHA's own PDFs are not.

Milestone 2 correction — **`src/data/clp-reference/fixtures/dataset.ts`'s header comment overclaimed
its provenance.** It says the 14 rows were "sourced from the consolidated Annex VI
harmonised classification table... cross-checked against SDS excerpts" — no such source
file exists anywhere in the repo or was actually fetched; the rows were hand-authored from
recall, not extracted. The engine/math built on top (validated against ECHA's own worked
examples) is unaffected, but the dataset itself must be relabeled as a fixture, and the real
ingestion work described in new Milestone 2.5 below still needs to happen before this is
used against any formulation outside the mock set.

Milestone 2 follow-ups — the mock dataset's Milestone 1 ambiguous-case framing had drifted
from current real regulatory fact for 1 of its 14 substances. Now resolved:

- **Acetic acid's "missing SCL" framing was stale — already resolved before Milestone 4
  started.** Real Annex VI does publish an SCL for acetic acid (Skin Corr. 1A ≥90%,
  Corr. 1B 25–90%, Irrit. 2 10–25%); `src/data/clp-reference/fixtures/dataset.ts` models the
  real SCL and `acidPhAdjuster`'s comment in `src/data/mock/formulants.ts` was corrected to
  say "Clean match" — found already fixed when Milestone 4 reviewed this section, no action
  needed.
- **Formaldehyde's real acute-toxicity classification is
  deliberately not modeled** in `src/data/clp-reference/fixtures/dataset.ts`, to keep the dataset's
  documented "4 acute toxicity substances" count accurate (chlorpyrifos, cypermethrin,
  methanol, xylene). Revisit if/when the dataset is expanded. Correction: this bullet
  previously guessed "Acute Tox. 3, all routes" from recall; Milestone 2.5's real ingestion
  shows formaldehyde's actual Annex VI entry (CAS 50-00-0) is Acute Tox. 4, oral route only
  (published ATE 500 mg/kg) — see `generated/annex-vi-data.json`. The fixture still
  deliberately omits it either way; this just corrects what the omitted real value is.

## Milestones

Each milestone is intended to be implementable as its own separate piece of work.

### 1. Schemas + mock dataset — done

Zod schemas for formulations, formulants, and declared substances. Hand-author the mock
dataset — deliberately include some clean matches and several ambiguous-path cases across
the 3 v1 hazard classes. Confirm final dataset size here (see Decisions).

Delivered: `src/schemas/` (substance/formulant/formulation Zod schemas), `src/data/mock/`
(4 fictional formulations, 11 reused formulants, 14 real substances with 4 tagged
ambiguous-match cases), Vitest coverage validating the dataset against the schemas.
Dataset-expansion TODO tracked under Decisions above.

### 2. CLP labeling: reference loader + deterministic summation engine + unit tests — done

The CLP/GHS labeling feature — decides what hazard label the _finished formulation_ must
carry (see Decisions above for how this differs from Milestone 3's EU sale eligibility
feature). Parse the trimmed ECHA C&L Inventory/Annex VI export. One pure function per hazard class
(acute toxicity, skin/eye corrosion, CMR). Vitest coverage against known worked examples,
including at least one sourced from official CLP guidance. Build in a tight loop with
Milestone 1 — the mock data shape will be discovered while building the engine.

Delivered: `src/schemas/clp-reference.ts` (Zod schemas for the 3 v1 hazard-class facets);
`src/data/clp-reference/` (a trimmed, real 14-substance Annex VI/C&L reference dataset,
`parseClpExportRow` loader with the Table 3.1.2 category→ATE conversion, a
`lookupByCasOrName` exact-match stand-in for Milestone 4's real matcher, and one synthetic
note-conditioned entry for engine test coverage); `src/engine/` (`compoundFormulation` +
`attachReferences` for decompose/aggregate/match, `classifyAcuteToxicity` — oral-only ATEmix
with the >10%-unknown correction and the §3.1.3.3(c) over-classification ceiling guard,
`classifySkinEyeCorrosion` — SCL/GCL additivity, the bridging rule, and GCL sub-category
stepwise resolution, `classifyCmr` — single-substance threshold, no cross-substance
summation, and `classifyFormulation` composing all three). 40 Vitest cases, including both
of ECHA's "Guidance on the Application of the CLP Criteria" v6.0 worked examples (§3.1.5.3,
Examples 11 and 12a) and end-to-end runs against all 4 real mock formulations. See the
Decisions/follow-ups above for a known Milestone-1-mock-data staleness issue surfaced while
researching real reference data (acetic acid's SCL).

### 2.5. Real Annex VI ingestion pipeline — done

Replaces the assumption (baked into Milestone 2's original framing) that a "trimmed real
export" already existed. No download/fetch step: the ECHA Annex VI Excel export (ATP23,
`src/data/clp-reference/ingestion/annex_vi_clp_table_atp23_en.xlsx`) was manually vendored; the
pipeline starts from that file already being present.

Delivered: `src/data/clp-reference/ingestion/` — a notation parser broken into small, unit-
tested pure functions (`hazard-classification.ts` for columns G/H, `column-l-notation.ts`
for column L's SCL/ATE/M-factor mini-language, `substance-identity.ts` for columns D/F
including bracket-tagged grouping-entry expansion, `note-codes.ts` for column M),
`assemble-row.ts` composing them per sheet row into `RawClpExportRow[]` (unchanged from
Milestone 2) plus a reject list, `workbook.ts` for the ExcelJS read (including a workaround
for ExcelJS's hard-coded refusal to load a workbook containing a sheet literally named
"History", which the real export has), and `pipeline.ts`/`run.ts`/`smoke-check.ts` wiring it
together. New devDependencies: `exceljs`, `jszip`, `tsx`, `@types/node`. New npm scripts:
`ingest:annex-vi` (regenerates the dataset) and `ingest:annex-vi:smoke` (opt-in sanity check
against the real xlsx, kept out of `npm test`).

Output: `src/data/clp-reference/generated/annex-vi-data.json` (the real `{provenance,
dataset}`, committed) + `generated/annex-vi.ts` (a thin typed wrapper re-exporting it as
`ClpReferenceEntry[]` — the dataset is JSON rather than a `.ts` array literal because
TypeScript's checker fails with "union type too complex to represent" on a literal this
large checked directly against `ClpReferenceEntry[]`). Barrel-exported from
`src/data/clp-reference/index.ts` alongside the fixture; `dataset.ts` and the engine's
`lookup` seam are otherwise untouched.

Scope is targeted, not full-fidelity: only the 3 v1 hazard families (acute toxicity oral,
skin/eye corrosion, CMR) are extracted; physical hazards, aquatic toxicity, M-factors, STOT,
sensitization, and non-oral acute-tox routes are recognized and discarded, not modeled. Of
4,441 real Annex VI rows, 3,740 entries were emitted (most of the sheet turned out to be
v1-relevant after all — acute toxicity/skin-eye/CMR are common hazard classes, unlike the
originally-assumed "most rows contribute nothing"). Only 4 rows (0.09%) ended up as
unexplained rejects after iterating the parser against the real export's reject report
twice — see `generated/annex-vi.rejects.json`; each remaining reject is a genuine one-off
notation anomaly (e.g. two H-codes on a single hazard-class line), not a systematic gap.

One real-data discovery worth noting for future ingestion work: column L's SCL cell is not
merely a modifier of what columns G/H declare — Annex VI's convention is that G/H states a
substance's headline classification (e.g. Skin Corr. 1B), while the SCL cell separately
spells out lower-severity bridging tiers (e.g. Skin Irrit. 2 at a lower concentration band)
that never get their own G/H line at all. The parser treats L as its own classification
source, unioned with G/H, rather than requiring every SCL to match a pre-declared G/H line —
an earlier, stricter version of the parser was silently discarding this real bridging data
for ~85 rows before this was caught by reviewing the reject report.

Verified end-to-end: an ad hoc exact-match lookup (throwaway, not committed — explicitly not
Milestone 4's real matcher) fed `classifyFormulation` the real generated dataset against a
mock formulation. It ran without error, and the resolved acetic acid Skin Irrit. 2 SCL
(10%) independently matches the real-world correction already noted below under "Milestone 2
follow-ups" for `acidPhAdjuster`.

The full dataset now exists for Milestone 4's matcher to be built and evaluated against —
previously that work was blocked on nothing beyond the mock formulations being available to
test against.

### 3. EU sale eligibility (the OK/not-OK verdict) — done

The EU sale eligibility feature — adds the final eligibility gate that was the actual point
of the application but had no implementation yet, see the "What 'eligible' means" decision
above. Legally and mechanically distinct from Milestone 2's CLP/GHS labeling feature, not
derived from it: a substance-identity ban (Reg. (EU) 2023/574) vs. concentration-weighted
mixture-classification math. Sits alongside the 3 CLP hazard-class verdicts as an
independent output.

Delivered: `src/engine/eligibility/co-formulant-eligibility.ts` (`classifyCoFormulantEligibility` —
Reg. (EU) 2023/574 Annex points 1-3, CMR 1A/1B substance-identity ban, unconditional on
concentration); `FormulationVerdict.eligible` + `.coFormulantEligibility` in
`src/engine/index.ts`, wired into `classifyFormulation`. 6 new unit tests plus updated
end-to-end assertions in `formulation.test.ts` against all 4 real mock formulations —
`agriguard480ec` and `fieldclearGranular` come back ineligible (both carry formaldehyde,
real Carc. 1B; `fieldclearGranular` also carries boric acid, real Repro. 1B), even though
in `agriguard480ec`'s case the formaldehyde concentration is well below any mixture-
classification threshold on its own path (see Milestone 2's cross-formulant-summation
CMR test) — the two mechanisms disagree on purpose, per the decision above.

Known follow-ups, both tracked under "Still open" above: points 4-10 of the Annex are
deferred (need reference data this project doesn't ingest yet); and the 1107/2009 Annex III
unintentional-impurity concentration exemption (0.1% w/w default, or the substance's own
CLP SCL) is not yet implemented — the current code bans on any nonzero declared
concentration, stricter than the real rule.

### 4. Substance matcher + ambiguity detection — done

CAS-number match, falling back to name/synonym match. Flags ambiguity with a reason code
(synonym mismatch, grouping entry, missing SCL, relevant note code) so the workflow knows
when to branch to the LLM+RAG path.

Delivered: `src/engine/shared/types.ts` (`AmbiguityReasonCode`, `AmbiguityReason`,
`SubstanceMatch`; `MatchedSubstance` gains `ambiguityReasons`, additive alongside the
existing `reference` — no changes needed to any of the 3 hazard classifiers or the
eligibility checker, which still only read `.reference`); `src/engine/matcher/
substance-matcher.ts` (`buildSubstanceMatcher` — CAS match, falling back to exact
case-insensitive name match, then flags grouping-entry siblings via a shared
`indexNumber`, note codes, and missing-SCL-on-CMR-classifications against the resolved
candidate; a substance can carry more than one reason at once, collected as an array, not a
single prioritized code). `attachReferences`/`classifyFormulation` retyped to take a
`match` function instead of the old `lookupByCasOrName` stand-in, which is now deleted;
`FormulationVerdict` gains `ambiguousSubstances`, the flat list a future workflow
(Milestone 7) would branch on.

No fuzzy-matching library was added — resolving what an unrecognized name/synonym actually
refers to stays deferred to the future LLM+RAG path (Milestone 5/6); this matcher only
detects that a name didn't resolve (`synonymMismatch`), never guesses at it.

Two-tier test coverage, deliberately: `src/engine/matcher/substance-matcher.test.ts` uses
small purpose-built synthetic entries for each reason code (the 14-row fixture has only one
row per substance by original Milestone 1/2 design, so it can't exercise grouping-entry
detection — a case needing sibling rows — at all), plus a nested "against the real Annex VI
dataset" describe block in that same file for real-dataset spot checks.
`src/engine/formulation.test.ts`'s `classifyFormulation.ambiguousSubstances` describe block
(fixture-based) shows 3 of the 4 designed flavors (Dursban Technical → synonymMismatch,
Formaldehyde → missingScl, phosphoric acid → relevantNoteCode — boric acid's grouping-entry
needs a sibling row the fixture doesn't have); the "against the real Annex VI dataset" block
in `substance-matcher.test.ts` runs the same 4 designed mock substances against the real
`annexViDataset` and confirms each produces its intended real-world reason code — including
the discovery that boric acid's real entry fires all 3 of groupingEntry, relevantNoteCode,
and missingScl simultaneously.

### 4.5. Known-safe substance allowlist — done

A curated, explicitly human-reviewed, provenance-tracked list of substances (seeded with
water, glycerol, kaolin) that are confirmed non-hazardous despite having no Annex VI entry —
checked by the matcher _after_ an Annex VI miss, before flagging `synonymMismatch`, so they
resolve as a confirmed-clean match instead of escalating to the future LLM+RAG path. Motivated
directly by real-world usability: water alone appears in nearly every mock formulation already
(and would in essentially any real one), and routing it through ambiguity resolution every
single time is both wasteful and not what a human reviewer would actually want flagged.

Stays a deliberate, curated exception list with its own recorded justification per entry
(who/when/why confirmed non-hazardous, and on what basis, given Annex VI's absence doesn't by
itself mean non-hazardous — see the closed-world invariant, `docs/ARCHITECTURE.md`) — never a
default "absence means safe" change to the matcher's own behavior, which would silently
reintroduce the exact false-negative risk the invariant exists to prevent for every other
substance. Positioned between Milestone 4 (extends its matcher with one more lookup tier) and
Milestone 5 (reduces how often the RAG path gets hit for cases that don't need it) — mirrors
the existing "X.5" convention used for Milestone 2.5.

Delivered: `src/schemas/known-safe.ts` (`KnownSafeSubstanceSchema` — `casNumber?`, `name`,
`reviewedBy`, `reviewedOn`, `basis`); `src/data/known-safe/` (a third data tier, kept separate
from clp-reference's fixture/generated split, seeding water/glycerol/kaolin with per-entry
review provenance). `buildSubstanceMatcher(dataset, allowlist = [])` gains an opt-in allowlist
parameter; on an Annex VI miss (post-CAS, post-name) it consults the allowlist and, on a hit,
returns a confirmed-clean match — a synthetic empty-facet `ClpReferenceEntry` (so the substance
is treated as known-not-toxic, _not_ unknown, and is correctly excluded from the >10%-unknown
ATEmix correction), empty `ambiguityReasons`, and a `knownSafe` provenance record on
`SubstanceMatch`. `FormulationVerdict` gains `knownSafeSubstances` (parallel to
`ambiguousSubstances`) so the "why treated as safe" decision is auditable in the verdict. The
allowlist is reached only after both dataset lookups miss, so it can never shadow real Annex VI
data, and a substance in neither Annex VI nor the allowlist still escalates as `synonymMismatch`
(closed-world invariant preserved). Tests: allowlist unit cases + real-dataset cases in
`substance-matcher.test.ts` (water/glycerol/kaolin resolve known-safe against the real dataset;
Dursban Technical still escalates), an end-to-end block in `formulation.test.ts` (water/glycerol
excluded from the unknown-toxicity correction against the real dataset), and
`src/data/known-safe/known-safe.test.ts` (schema + provenance validation).

### 5. Guidance corpus + retrieval tools

Acquire the real regulatory source documents, extract them into citable, addressable units,
and expose them as Mastra tools. Introduces Mastra (`@mastra/core`, `@mastra/rag`,
`@mastra/libsql`), which earns its place here rather than sitting unused: agent tools plus
the vector store.

Re-cut from the original "PDF ingestion + RAG store" framing so the milestone delivers
something runnable — it ends with a working `npm run guidance:query`, not just a populated
database. See the "Guidance corpus source set", "Guidance document acquisition", and
"Retrieval strategy" decisions above for the source set and the two-tool retrieval shape.

Planned deliverables: `src/data/guidance/` (a fourth data tier, kept separate from the
fixture/generated/known-safe three — see ARCHITECTURE.md); an acquisition + extraction
pipeline following the `clp-reference/ingestion/` layering convention (pure parsers ->
`pipeline.ts` with no writes -> `run.ts` writes -> opt-in `smoke-check.ts`), with **two
extraction paths** since the sources are not one format: XHTML for the consolidated
regulation, PDF for the three ECHA guidance documents; section-addressed chunks carrying
citation anchors so a citation reads "Annex VI Part 1, Note B" rather than "chunk 447"; a
rejects sidecar for anything unchunkable, mirroring `annex-vi.rejects.json` and the
ingestion-time closed-world invariant; the ATP/edition-alignment check described under
Decisions; a Mastra instance with `LibSQLStore` (workflow snapshots) and `LibSQLVector`
(embeddings, from the local embedder); and four retrieval tools — `lookupNote`,
`lookupIndexEntry`, `searchGuidance`, `lookupSubstanceIdentity`.

The citation anchor is format-dependent, not one flat shape: `documentId`, `docVersion`,
`section` and `noteCode?` apply to every chunk, while `page` exists **only** on PDF-derived
chunks — the consolidated regulation is XHTML and has no pages, so requiring `page` everywhere
would mean inventing one for the single document that carries the note definitions.

`lookupSubstanceIdentity` wraps ECHA CHEM's undocumented but working JSON API
(`chem.echa.europa.eu/api-substance/v1/substance`; real parameters are `pageIndex`, `pageSize`,
`searchText`). Verified 2026-07-30: it returns full synonym sets, obsolete CAS numbers and index
numbers — for boric acid, index `005-007-00-2` plus five CAS numbers — which is better identity
data than any PDF for `synonymMismatch`. It is unversioned and could break without notice, so it
gets wrapped and cached rather than depended on directly.

Two constraints on that tool, both non-optional:

- **Naming data only.** It may return names, synonyms, current and obsolete CAS numbers, EC
  numbers and index numbers, and is structurally blocked from returning any classification
  field — enforced by the wrapper's own schema, not by prompt wording. This revisits, narrowly,
  the standing decision to keep C&L self-notification data out of v1 (ARCHITECTURE.md): C&L may
  help _find_ the right Annex VI row, but may never _substitute_ for one. The original objection
  was to trusting company-submitted classifications, which naming data does not touch.
- **Ranked candidates, not one answer.** The data is visibly dirty: the top hit for
  `formaldehyde` is a record named "Reaction mass of 50-00-0 and 67-56-1" whose CAS field is the
  literal string `"-"` and whose IUPAC name list contains the literal string `"test"`. The agent
  must be shown several candidates and state which it picked and why.

One engine change is needed: `AmbiguousSubstanceSummary` (`src/engine/index.ts`) currently
drops `reference`, so `noteCodes` and `indexNumber` — exactly the keys the addressed-lookup
tools need — are unreachable from the verdict. Both get added to the summary.

### 6. Ambiguity-resolution agent + citation schema + human verification

The one genuine LLM judgment point. A Mastra agent reads retrieved regulatory text and
returns a Zod-enforced structured resolution — never free text, and never a number (see
"What the agent returns" under Decisions).

Planned deliverables: a Mastra agent on OpenRouter `poolside/laguna-xs-2.1` (verified present
in OpenRouter's catalogue, alongside a `:free` variant; the `openrouter/` prefix used elsewhere
in these docs is the AI-SDK provider prefix, not part of the model id) wired to Milestone 5's
tools; `ResolutionSchema` (`resolved`, `reference?`, `citations[]`, `confidence`, `reasoning`)
where every citation must reference a real ingested chunk — validated against the store, not
trusted; the resolved reference fed back through the existing deterministic classifiers; and
workflow suspend/resume so a human approves, rejects, or corrects the finished verdict.
`FormulationVerdict` gains resolution and approval provenance, so the final output distinguishes
three kinds of claim: numbers traced to pure functions, rulings traced to cited clauses, and
approvals traced to a named human.

Every ambiguous substance is routed to the agent, including the `missingScl`-only cases — see
"Accuracy over cost" under Decisions. On the real dataset that means the agent path is the
common path, not an exception: 2,034 of 3,740 Annex VI entries (54.4%) carry at least one reason
code.

Human-in-the-loop is a Mastra native primitive here, not custom plumbing: a step calls
`suspend()`, the run snapshot persists to `LibSQLStore`, and `resume()` continues from any
interface later. The gate sits **after** the classifiers, on the assembled verdict, rather than
inside the loop over ambiguous substances — see "Where the human reviews" under Decisions for
why. Because the classifiers are pure, a reviewer rejecting one resolution costs a single
recompute, so nothing is lost by deferring review to the end.

Two of the four mock formulations already exercise this path end to end: `agriguard480ec`
(formaldehyde, real note codes B/D/F) and `fieldclearGranular` (also boric acid — grouping
entry, note 11, and a missing SCL simultaneously).

### 7. Workflow orchestration end-to-end + observability

Wire the full DAG: decompose → match → branch(clean/ambiguous) → aggregate → classify →
format. Enable Mastra's OpenTelemetry export.

### 8. Eval suite in CI

Mastra evals/scorers: schema validity, citation groundedness, adversarial-case handling.
Extend with token-usage/cost logging (clean-match path vs. ambiguous-fallback path) and
guardrail/adversarial fixtures (malformed PDF chunk, contradictory retrieved text,
ungrounded-citation attempts).

The headline metric is **reviewer time saved, not tokens saved** — see "Accuracy over cost"
under Decisions. Token/cost logging stays, but as an operational number rather than the thing
being optimised: with 54.4% of Annex VI entries flagged, a cost comparison between the clean
and ambiguous paths says little, whereas "did the citation let a reviewer confirm this without
opening the guidance PDF" is the question the application exists to answer.

### 9. Minimal API + frontend

Thin HTTP API wrapping the workflow, deployed to a free-tier PaaS (Render/Fly.io/Railway).
Minimal frontend: pick a mock formulation, view the JSON verdict rendered readably. Skip
deploy-automation/CI-CD for the deployment itself and skip a fully designed UI.

### 10. Polish

Lint/CI cleanup. README/ARCHITECTURE final pass, trace/span screenshot, cost comparison
numbers.

## Status

Milestones 1, 2, 2.5, 3, 4, and 4.5 done. Milestone 2's reference dataset was a fixture, not real
ingested data (see the correction above); Milestone 2.5 supplied the real one
(`src/data/clp-reference/generated/annex-vi.ts`, 3,740 entries from ATP23), ingested from
the vendored Excel export via `src/data/clp-reference/ingestion/`. Milestone 3 added the
EU sale eligibility verdict (the OK/not-OK gate) that was missing until now — see "What
'eligible' means" under Decisions — as its own feature, distinct from Milestone 2's CLP/GHS
labeling. Two follow-ups remain open on Milestone 3: points 4-10 of the Annex, and the
1107/2009 Annex III concentration-exemption threshold (see "Still open" above). Milestone 4
replaced the `lookupByCasOrName` test stand-in with the real substance matcher
(`buildSubstanceMatcher`), flagging ambiguity with a reason code and resolving the mock
dataset's stale acetic acid ambiguous-case framing along the way — see Milestone 4 above and
the corrected Milestone 2 follow-ups. Milestone 4.5 added the known-safe substance allowlist
(`src/data/known-safe/`, seeded with water/glycerol/kaolin) as a third, provenance-tracked data
tier the matcher consults after an Annex VI miss — resolving those fillers as confirmed-clean
known-safe matches instead of escalating, without weakening the closed-world invariant for any
other substance.

Milestone 5 (guidance corpus + retrieval tools) is next, and Milestones 5 and 6 were re-cut
while planning it. The original split — "build a RAG store" then "add an LLM step" — left
Milestone 5 with no runnable behaviour and deferred every interesting decision to Milestone 6. The boundary now falls so that Milestone 5 ends with a queryable corpus
(`npm run guidance:query`) and Milestone 6 adds the agent and human verification on top.
The open "PDF source set" decision is closed as part of that (see Decisions). Mastra arrives
at Milestone 5 as originally planned.

The measurements that shaped this — taken against the real 3,740-entry dataset, and worth
keeping because they say how often each agent path will actually fire: `relevantNoteCode`
covers 1,036 entries drawn from a closed set of 27 note codes; `groupingEntry` covers 458
entries across 138 index numbers; `missingScl` fires on 1,645 of 1,678 CMR entries, because
a missing SCL is the normal case and the generic limit already applies. **In total 2,034 of
3,740 entries (54.4%) fire at least one reason code, and 742 fire `missingScl` alone** — so the
agent path is the common path, not the exception, which is why "accuracy over cost" is recorded
as an explicit decision above rather than left implicit. One caveat on the grouping-entry
figure: all 138 groups have siblings that agree on every _v1_ hazard facet, but v1 deliberately
excludes aquatic toxicity and M-factors, which is exactly where Annex VI group entries usually
diverge — so that agreement is a scope artifact, not a fact about Annex VI, and it should not be
read as evidence that grouping entries are uninteresting.

Two claims that earlier drafts of this plan asserted from recall have since been checked against
the real consolidated regulation text and one was wrong. Annex VI Part 1 defines notes **A–X and
1–12**, not "A–U, 1–10": the `X`, `11` and `12` codes appearing in the ingested dataset are
genuine, and `note-codes.ts` is correct to emit them. The dataset uses 27 of the defined codes;
the rest are defined but unused by v1-relevant rows. The three ECHA guidance version numbers
remain unverified — see the source-set decision.
