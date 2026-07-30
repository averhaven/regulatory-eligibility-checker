# Architecture

## Functional requirements

1. Decompose formulation → formulants → declared substances, compounding concentrations
   correctly (e.g. formulant at 40% of product, containing 0.3% of a substance → 0.12% of
   finished product).
2. Match each substance against the CLP reference dataset (CAS number, then
   name/synonym). Clean match → deterministic path. No/ambiguous match → escalate to
   LLM+RAG. **Closed-world invariant:** "no match" is only a safe signal that a substance
   is genuinely unclassified once the reference dataset is the real, complete Annex VI. On
   any partial/fixture dataset, "no match" must always mean "escalate as unmatched," never
   "treat as non-hazardous" — the two are indistinguishable to the matcher and conflating
   them silently produces false-negative verdicts.
3. Aggregate matched substances into per-hazard-class totals across the whole
   formulation (not per-formulant).
4. Apply the hazard-class-specific deterministic rule.
5. Resolve ambiguous matches — note codes, grouping entries, missing SCLs, unrecognized
   names — with an LLM agent reading real regulatory text, returning a Zod-enforced
   structured resolution with citations. The agent returns resolved _reference data_, never
   an authored verdict: its output is fed back through the same deterministic classifiers,
   and a named human approves the assembled verdict before it is trusted. See "Agent
   architecture" below.
6. **CLP/GHS labeling** (see Milestone 2): emit a verdict per hazard class, with full
   provenance: every contributing substance, which formulant it came from, which data row
   or PDF clause justified it.
7. **EU sale eligibility** (see Milestone 3): emit a final eligible/not-eligible verdict —
   the actual deliverable. Per Reg. (EU) 2023/574 (implementing Art. 27 of Reg. (EC)
   1107/2009), a co-formulant classified CMR Category 1A/1B is unacceptable in a plant
   protection product outright, regardless of its concentration. This is not derived from
   the 3 hazard-class verdicts above — those are classification/labelling outputs, not
   authorisation cut-offs — see `docs/PLAN.md`'s "What 'eligible' means" decision for why
   the two mechanisms are deliberately different and what's still out of scope (the Annex's
   points 4-10).

**Non-negotiable:** every number in the output traces to a deterministic function or a
cited source — never an LLM-asserted number. LLM citation output is Zod-enforced
structured data, not free text.

## Non-functional requirements

- Strict TypeScript + Zod as the single shared schema across mock data, tool I/O, and
  workflow state.
- ESLint + typescript-eslint + Prettier; Vitest for the deterministic engine; Mastra's
  eval/scorer framework for agent-behavior regression; CI (GitHub Actions) running lint +
  typecheck + test + eval.
- Mock data must be unambiguously fictional; CLP reference data and PDF guidance are the
  real public ECHA artifacts, so the repo can't be mistaken for real regulatory advice.
- **Provenance discipline**: any file or comment that claims to represent real regulatory
  data must trace to an actual downloaded/fetched source artifact (URL + retrieval date +
  ATP/version), never to hand-authored or model-recalled content. Hand-authored fixture
  data is legitimate for engine unit tests but must be labeled as a fixture, not described
  as "sourced from" or "cross-checked against" real documents unless that process actually
  happened and is reproducible.

## Components

| Component                                          | Job                                                                                                                                                                                                                                                                                                                                                                                         | Mastra primitive                                                                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mock formulation/formulant DB                      | Hand-authored fictional dataset                                                                                                                                                                                                                                                                                                                                                             | Zod schema + JSON                                                                                                                                        |
| Reference data sourcing + Annex VI notation parser | Parses ECHA's vendored Annex VI Excel export — free-text notation cells (SCL conditions, category-conditioned entries, note-code references) — into `RawClpExportRow`s; records provenance (ATP version, ingestion date). Acquisition itself was manual (the xlsx was downloaded once and committed, not fetched by this script — see below)                                                | Script (`src/data/clp-reference/ingestion/`, run offline via `npm run ingest:annex-vi`, output committed — not a live workflow Tool touched per-request) |
| CLP reference loader                               | Normalizes `RawClpExportRow`s into engine-facing `ClpReferenceEntry`s (Table 3.1.2 category→ATE conversion, etc.) — fed by both the hand-authored fixture rows and the real ingestion pipeline's output                                                                                                                                                                                     | Tool                                                                                                                                                     |
| Substance matcher                                  | CAS/synonym match, flags ambiguity with a reason code; enforces the closed-world invariant above                                                                                                                                                                                                                                                                                            | Tool                                                                                                                                                     |
| Guidance corpus + retrieval tools                  | Acquires and chunks real regulatory text — consolidated CLP as XHTML via the EU Cellar endpoint (Table 3 excluded), ECHA guidance PDFs browser-assisted past the WAF — with format-dependent citation anchors. Exposes addressed lookup (`lookupNote`, `lookupIndexEntry`), vector search (`searchGuidance`, local embeddings), and naming-only identity lookup (`lookupSubstanceIdentity`) | Tools + RAG pipeline (`src/data/guidance/`, ingested offline via `npm run guidance:ingest`; the tools themselves are live workflow Tools)                |
| Hazard-class summation engine                      | One pure function per hazard class                                                                                                                                                                                                                                                                                                                                                          | Tools                                                                                                                                                    |
| Co-formulant eligibility checker                   | Reg. (EU) 2023/574 Annex points 1-3 — CMR 1A/1B substance-identity ban, independent of the hazard-class summation engine                                                                                                                                                                                                                                                                    | Tool                                                                                                                                                     |
| Ambiguity-resolution agent                         | The one genuine LLM judgment point: reads retrieved regulatory text, returns a resolved reference entry plus validated citations — never an authored verdict and never a number                                                                                                                                                                                                             | Agent step (embedded, not top-level)                                                                                                                     |
| Human verification gate                            | Suspends after classification so a reviewer approves, rejects, or corrects the assembled verdict; rejecting one resolution costs a single pure recompute, not a re-run                                                                                                                                                                                                                      | Workflow `suspend()`/`resume()` over `LibSQLStore` snapshots                                                                                             |
| Output formatter                                   | Assembles verdict + citations, including which Annex VI/ATP version was checked                                                                                                                                                                                                                                                                                                             | Workflow step (deterministic)                                                                                                                            |
| Orchestration                                      | decompose → match → branch(clean/ambiguous) → aggregate → classify → format                                                                                                                                                                                                                                                                                                                 | Workflow (`.then()`/`.branch()`)                                                                                                                         |
| Eval suite                                         | Vitest for engine; Mastra evals/scorers for citation validity + groundedness + adversarial cases                                                                                                                                                                                                                                                                                            | Evals                                                                                                                                                    |

## Reference data: sourcing, authority, and versioning

Two tiers of ECHA data exist, with different legal weight:

- **Table 3, Annex VI to CLP Regulation (EC) 1272/2008** — the harmonised classification
  list, amended a few times a year by ATPs (Adaptations to Technical Progress). The
  authentic text is the Official Journal publication of the base regulation plus each
  amending ATP individually; **every convenience rendering of it is unofficial**, and it is
  worth being precise about that because there are two, at the same trust level rather than
  one above the other. ECHA publishes a per-ATP-versioned Excel export at
  echa.europa.eu/information-on-chemicals/annex-vi-to-clp, which ECHA itself marks
  unofficial and disclaims responsibility for. The EU Publications Office serves a
  consolidated text via EUR-Lex/Cellar, which carries its own disclaimer in its header —
  "this text is meant purely as a documentation tool and has no legal effect… the authentic
  versions… are those published in the Official Journal." So the consolidated text is an
  editorial consolidation, not the source of truth, and if a specific entry is ever
  disputed the answer is in the OJ, not in either rendering. This project ingests the ECHA
  Excel export (practical, structured, ATP-versioned) for classification data and records
  which ATP version was ingested; it separately reads the consolidated text for regulatory
  _prose_ the Excel export does not contain (see the guidance corpus below).
- **C&L Inventory self-notifications** (ECHA CHEM, chem.echa.europa.eu) — company-submitted
  classifications for substances with no harmonised entry. Not legally binding, and
  different notifiers can disagree. Out of v1 scope: a substance with no harmonised Annex VI
  entry gets no reference entry at all and must be surfaced as unmatched, not silently
  resolved via self-notification data. Revisit only if the matcher's false-negative rate on
  real formulations makes this necessary.

  **One narrow exception, added at Milestone 5: naming, never classification.** The same host
  exposes an undocumented substance API whose _identity_ data — synonym sets, obsolete CAS
  numbers, index numbers — is the best available fix for `synonymMismatch`, and is better than
  any PDF for it. The `lookupSubstanceIdentity` tool may read those fields and is structurally
  blocked (by the wrapper's own schema, not by prompt wording) from returning any classification
  field. The distinction is exactly the one the exclusion above cares about: C&L may help
  _find_ the right Annex VI row, but may never _substitute_ for one. The original objection was
  to trusting company-submitted classifications, and naming data does not touch it. The tool
  returns ranked candidates rather than a single answer, because the data is measurably dirty —
  the top hit for `formaldehyde` is a reaction-mass record whose CAS field is the literal string
  `"-"` and whose IUPAC name list contains the literal string `"test"`.

Because Annex VI changes over time, `ClpReferenceEntry`'s provenance (dataset ingestion
date + ATP version) is captured at the dataset level today —
`generated/annex-vi.ts`'s `annexViProvenance` records the source filename, ATP23 (the
version vendored in this repo), and ingestion date. Threading that provenance through to
each individual verdict's _output_ is still later workflow/formatter work (not part of
Milestone 2.5), so a verdict is not yet self-describing about which ATP it was checked
against — only the dataset as a whole is. Re-ingestion (new ATP published) is a manual,
re-run-the-pipeline-and-diff-the-output process (`npm run ingest:annex-vi`), not automatic
polling — no v1 requirement for that.

The closed-world invariant above (see Functional requirements) is enforced at ingestion
time too, not only at match time: any row or cell the notation parser can't confidently
structure into one of the 3 v1 hazard families is collected into
`src/data/clp-reference/generated/annex-vi.rejects.json` rather than silently dropped or
best-effort-guessed, so a gap in parsing coverage stays visible and reviewable instead of
silently producing a false "not classified" for some substance.

**Two separate datasets, two trust levels, never blurred:**

- `src/data/clp-reference/fixtures/dataset.ts` — a small, hand-authored, 14-entry fixture for fast
  engine unit tests, explicitly labeled as a fixture, not verified against a primary
  source.
- `src/data/clp-reference/generated/annex-vi.ts` (backed by
  `generated/annex-vi-data.json`) — the real, full reference dataset (3,740 entries, ATP23),
  produced by `src/data/clp-reference/ingestion/` parsing the vendored Excel export — this
  is what the application actually runs formulations against. Machine-generated and marked
  as such in its own header comment; never hand-edited, regenerated via
  `npm run ingest:annex-vi` instead.

These are two different files with two different trust levels, and neither should claim to
be the other.

**A third tier — the known-safe allowlist** (`src/data/known-safe/`, Milestone 4.5) — is
deliberately kept separate from both of the above. It is neither Annex VI data nor a fixture:
it is a small, curated, human-reviewed list of substances confirmed non-hazardous _despite
having no Annex VI entry_ (water, glycerol, kaolin), each carrying its own review provenance
(who/when/why, and on what basis). The matcher consults it only _after_ an Annex VI CAS+name
miss, before flagging `synonymMismatch`, and resolves a hit as a confirmed-clean known-safe
match (a synthetic empty-facet reference, so the substance is treated as known-not-toxic rather
than unknown). This does **not** relax the closed-world invariant: it is a per-substance
exception with recorded justification, never a default "absence means safe" rule — a substance
in neither Annex VI nor the allowlist still escalates as unmatched, exactly as before. It is the
curated, auditable counterpart to the deliberately out-of-scope C&L self-notification auto-
resolution above: instead of trusting company self-classifications, a human vouches for each
entry by name.

**A fourth tier — the guidance corpus** (`src/data/guidance/`, Milestone 5) — is the real
regulatory _prose_ the agent reads, as opposed to the three tiers of structured
classification data above. It is real sourced text, so it carries the full provenance
discipline: URL, sha256, retrieval date, and document version per source. Two things make
it a distinct tier rather than more reference data. First, nothing in it is ever consulted
by the deterministic engine — it exists only to ground an agent's citation. Second, its
acquisition is not reproducible in CI the way `npm run ingest:annex-vi` is: every
`echa.europa.eu` guidance PDF returns HTTP 403 behind an Azure WAF challenge, so those 3
documents are downloaded by hand once and committed (see PLAN.md's "Guidance document
acquisition" decision), while only the consolidated CLP text — served by the EU Publications
Office Cellar endpoint, which is scriptable — can be fetched automatically. Because ECHA reuses the same
URL across document versions, a changed sha256 means a new version of a document and must
fail loudly rather than silently re-ingest.

The corpus is not one format. The consolidated regulation arrives as a single ~27MB XHTML
document (Cellar serves no PDF variant), while the three ECHA guidance documents are PDFs — so
extraction has two paths, and the citation anchor is format-dependent: `documentId`,
`docVersion`, `section` and `noteCode?` on every chunk, with `page` only on PDF-derived chunks.

**Annex VI Table 3 is deliberately excluded from the corpus.** The consolidated text contains
the full table, but those rows are already ingested as the `generated/` tier; chunking them again
as prose would put a second, unverified copy of legally binding classification data into the
vector store, which the agent could then cite in preference to the deterministic dataset. That is
the tier-blurring this whole section exists to prevent. Everything else in the regulation stays
in — notably Article 10, which defines specific concentration limits.

For the same reason the tiers must stay version-aligned: the Excel export says _which_ notes a
substance carries, while the consolidated text says what those notes _mean_, and note wording
gets amended. Corpus ingestion therefore refuses to build when the regulation text's edition does
not match the dataset's ATP number, rather than quoting one edition to explain another's row.

What is committed follows the Annex VI precedent: the acquired source documents and the extracted
chunk JSON are committed; the LibSQL vector database is gitignored and rebuilt locally from those
chunks. Embeddings come from a local in-process model rather than an API — OpenRouter, the agent's
provider, publishes no embedding models at all — which also means CI can rebuild the store with no
secrets.

The ingestion-time closed-world invariant applies here too: any section the extractor can't
confidently structure into an addressable, citable chunk goes to a rejects sidecar rather
than being silently dropped, exactly as `annex-vi.rejects.json` does for the Excel export.

## Agent architecture: what the LLM decides, and what it never decides

The agent **never authors the verdict**. It produces resolved _reference data_ — "this
declaration is chlorpyrifos, CAS 2921-88-2, per §X of document Y" — which is then fed back
through the same deterministic classifiers built in Milestone 2. The LLM decides what the
substance is and which rule applies; it never decides what the number is.

Stated that way deliberately, because two true things about this pipeline read as
contradictory if stated loosely. The agent contributes to a verdict it does not author: every
number in that verdict comes from a pure function and every ruling from a cited clause. And the
verdict is not trusted until a named human signs off on it. "The agent never produces the
verdict" is about _authorship_, not about the agent being absent from the path.

This is the mechanism behind the non-negotiable stated above. It is not a restriction on
the agent's usefulness: identity resolution, note interpretation, and judging whether a
group entry applies to a particular formulation are exactly the tasks a human regulatory
reviewer spends time on, and all of them are open-ended judgment. What the agent is kept
away from is arithmetic — which is already written, already unit-tested against ECHA's own
worked examples, and would only get less reliable if an LLM did it. The finished
deterministic engine is therefore an asset to the agent layer rather than something the
agent competes with.

The full path, with each stage's trust basis:

```
formulation
  -> compoundFormulation                 deterministic
  -> buildSubstanceMatcher               deterministic
       |- clean match -----------------------------------------.
       '- ambiguous (4 reason codes, 54.4% of Annex VI)         |
            -> ambiguity-resolution agent      LLM judgment     |
                 tools: lookupNote | lookupIndexEntry           |
                        searchGuidance | lookupSubstanceIdentity|
            -> ResolutionSchema (Zod, citations validated       |
               against real ingested chunks)                    |
            -> resolved reference ---------------------------->-'
  -> classifyAcuteToxicity | SkinEyeCorrosion | Cmr   deterministic
     classifyCoFormulantEligibility                   deterministic
  -> FormulationVerdict
  -> human approves / rejects / corrects the verdict         HITL
       '- rejection -> recompute (pure, ~free) --------------->-'
```

The human gate sits at the end, on the assembled verdict, rather than inside the loop over
ambiguous substances. Two reasons, both specific to this codebase. The classifiers are pure
functions, so a rejected resolution costs one recompute rather than a re-run — which makes
deferring review nearly free. And a reviewer judging a resolution wants to see what it _did_:
approving "this declaration is chlorpyrifos" in isolation, with no consequence visible, is a
worse review than approving it alongside the hazard verdict it produced.

The resulting verdict distinguishes three kinds of claim, each with a different warrant:
numbers traced to pure functions, rulings traced to cited regulatory clauses, and approvals
traced to a named human.

**Cost is not a design constraint here; reviewer time is.** Every ambiguous substance goes to the
agent, including the ~742 entries whose only flag is a missing SCL and where the generic limit
plainly applies. Skipping the document check on those would not save the work, it would move it
to the reviewer — and a reviewer who has to open the guidance PDF anyway has gained nothing from
the application. See PLAN.md's "Accuracy over cost" decision.

**Retrieval is hybrid, and that is a matter of accuracy rather than LLM avoidance.** When
the matcher flags note code `B`, the agent needs Note B — an addressed lookup, since a
similarity search can return Note D and there is no upside traded for that risk. When the
question is "how does an SCL apply when a substance arrives via two formulants," there is no
key to look up and the answer is somewhere in ~700 pages of guidance, which is what vector
search is for. Both are tools on the same agent; the agent chooses. See PLAN.md's "Retrieval
strategy for the guidance corpus" decision for the measurements behind this.

## Key architecture decision: workflow-first, not a free-roaming agent

The pipeline is a fixed DAG with only one point of genuine open-ended reasoning
(ambiguous-match/note-code resolution). Letting an LLM decide _whether_ to run the
summation step or _whether_ to check a CMR threshold adds risk (skipped steps,
nondeterminism) with no benefit. The ambiguity-resolution step is scoped as a single
embedded LLM node inside an otherwise deterministic workflow.

## Observability, cost, and guardrails

- **Observability/tracing** — Mastra's built-in OpenTelemetry export (dev
  server/playground visualizes traces locally); document a real trace/span in this
  README/docs once implemented.
- **Cost/latency tracking** — log token usage per run and surface the cost delta between
  the "clean match" path (near-zero) and "ambiguous fallback" path (LLM+RAG call).
- **Guardrail/adversarial evals** — adversarial eval fixtures (malformed PDF chunk,
  contradictory retrieved text, attempts to produce a citation not grounded in a real
  ingested chunk) plus a validator ("citation must reference an actual retrieved chunk
  ID, else fail").
- **Deployment** — a thin HTTP API wrapping the workflow, deployed to a free-tier PaaS
  (Render/Fly.io/Railway), with a minimal frontend (pick a mock formulation, view the
  JSON verdict rendered readably). Deliberately minimal: no deploy-automation/CI-CD for
  the deployment itself, no fully designed UI.

## Verification approach

- Unit tests (Vitest) for every hazard-class summation function against known worked
  examples, including at least one sourced from official CLP guidance so correctness is
  externally verifiable.
- Mastra evals/scorers run in CI: schema validity of agent output, citation groundedness
  (does the cited chunk/row actually exist and support the verdict), adversarial-case
  handling.
- End-to-end manual run against the mock dataset, checking the full
  decompose → match → branch → aggregate → classify → cite → format path for both a
  clean-match formulation and one that exercises the ambiguous/RAG fallback path.
