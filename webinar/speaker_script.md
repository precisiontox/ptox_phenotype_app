# PrecisionTox Data Explorer webinar: phenotype data, app and Chemical Library

**Slot:** 10–15 min (scripted for ~13 min, leaving room for slack)
**Demo chemical:** Cadmium chloride (PTX001). **Backup:** 5-Fluorouracil (PTX104)
**Through-line question:** *"What does cadmium do across species, and at what concentration?"*

Numbers below come from the live database on 2026-11-29. Re-check them the day before.

---

## 0:00 – 2:00 · Hook and context (slides 1–4)

**Slide 1 · Cover (~10 s)**

> "Hi everyone, I'm [name] from [institution]. In the next quarter of an hour I'll show you the phenotype part of the PrecisionTox Data Explorer, and the Chemical Library it's built around."

**Slide 2 · Six systems, six labs, diverse data (~50 s)**

> "Let me start with where the data comes from. In PrecisionTox we test one shared chemical library in **six biological systems**: zebrafish and *Xenopus* embryos, the water flea *Daphnia*, the fruit fly, the nematode *C. elegans*, and human HepG2 cells.
>
> These experiments run in different labs at **six institutions**, and each system produces its own kind of phenotypic data. They all share one thing: **mortality**, measured in the range-finding experiments that set the test concentrations. On top of that, each system has its own endpoints. There's morphology and behaviour in the fish and frog embryos, behaviour in *Daphnia* and flies, and reporter-gene assays and cytotoxicity in the human cells. Zebrafish alone has more than 80 endpoints."

**Slide 3 · Built to answer questions like these (~50 s)**

> "That diversity is a strength, but it comes at a cost. Every lab has its own protocols, file formats, column names and concentration units. Without a tool like this, any comparison means **chasing spreadsheets**: collecting files from each partner, working out what each column means, converting units, matching treatments to their controls, and only then starting the actual analysis.
>
> The phenotype explorer does that work once, in a single harmonised database, so you can go straight to the science. It was designed to help you answer questions like these:
> - *Which organisms and endpoints have data for my chemical, and who produced it?*
> - *Which chemicals hit this endpoint hardest, and from what concentration?*
> - *Does a chemical affect different species in a consistent way?*
> - *Which chemicals share a phenotypic profile with the one I care about?*
>
> To show you how, I'll follow one chemical the whole way through: **cadmium chloride**. Everyone here knows cadmium, which makes it a good test of whether the tool tells us something sensible."

**Slide 4 · Numbers (~10 s, optional, skip if short on time)**

> "Altogether: 254 chemicals, about 4,200 experiments and 1.6 million phenotype records."

*Partners (please confirm the names):* zebrafish: KIT, UFZ · *Xenopus*: WatchFrog · *Daphnia*: EMBL, UoB · fly: EMBL, IUB · *C. elegans*: IUB · HepG2: KIT, UFZ.

---

## 2:00 – 3:45 · Chemical Library (slide 6 → live)

**Switch to browser:** `dex.precisiontox.org/chem`

> "Everything starts from the chemical. The PrecisionTox library is a curated set of 254 compounds chosen to span modes of action: pesticides, pharmaceuticals, industrial chemicals, metals, endocrine actives."

Demo:
1. Search **cadmium chloride** → open its page.
2. Point at: PTX code (**PTX001**), identifiers (CAS / InChIKey / links out) and physchem properties. *[Check which fields the page shows and name them.]*
3. > "The PTX code is the key that connects this compound to every experiment in the database, whichever partner or organism produced the data."

**Transition:** > "So which organisms actually have data for it? Let's look at the phenotype overview."

---

## 3:45 – 5:00 · Phenotype Data Overview (slide 7 → live `/`)

> "This dashboard is a live summary of what's in the database."

Point at, in order:
1. **Data composition:** records by organism. Zebrafish dominates the record count (~1.2 M) because it has the richest morphology and behaviour panel (84 endpoints).
2. **Coverage by organism:** every organism covers roughly 180–205 of the chemicals, so cross-species comparison is possible for most of the library.
3. **Endpoint categories by organism:** zebrafish = morphology + behaviour; fly = behaviour; human cells = reporter-gene assays (ARE, GR) + cytotoxicity; etc.
4. **Partner × biosystem table:** > "Each cell tells you which lab produced which data, which matters when you interpret it."

**Be honest:** > "Coverage isn't uniform. *C. elegans*, for example, currently has two endpoints, while zebrafish has 84."

---

## 5:00 – 6:30 · Experiment Records (slide 8 → live `/experiments/`)

Demo: filter **chemical = cadmium chloride** (optionally organism = *Danio rerio*).

> "Every value you'll see in a plot traces back to a row here: which partner, which biosystem, exposure duration, the concentration series, replicates, and the matching controls."

Point out: zebrafish has **12 concentrations from 1.6 to 960 µmol/L** for cadmium.

> "Trust matters a lot in toxicology, and this is where it comes from. Nothing in the plots is a black box."

---

## 6:30 – 9:30 · Single-Endpoint View (slide 9 → live `/explore/`): the core of the demo

Select: **Organism: *Danio rerio*** → **Category: morphology** → **Endpoint: Mean Eye Area** (96 h).
*(Alternatives if it looks flat on the day: Swim Bladder Area, Head Length (Dorsal View).)*

1. **Distribution.** > "This is how the endpoint behaves across all chemicals and controls, so you can see what 'normal variation' looks like."
2. **Chemical ranking.** > "Here's where cadmium sits compared with the rest of the library for this endpoint. It's among the strongest responders."
3. **Dose-response.** > "And here is the concentration-response for cadmium, with the control band. You can see where the response leaves the control range, which gives you a rough point of departure."
4. **Database records** table under the plot: > "And again, the underlying records are right here."

**Optional switch (if time allows, ~30 s):** organism → *Homo sapiens*, endpoint → **IR oxidative stress response activation** (AREc32). This is cadmium's strongest human signal (z ≈ 36).
> "That's mechanistically what we'd expect: cadmium is a textbook Nrf2/ARE activator."

---

## 9:30 – 12:00 · Multi-Endpoint View (slide 10 → live `/compare/`)

Select: **Organism: *Danio rerio*** · metric: **z-score** · all morphology endpoints.

> "One endpoint at a time is useful, but toxicologists think in profiles. This heatmap puts chemicals against endpoints, so each row is a phenotypic fingerprint."

1. Find the **cadmium** row and describe its pattern: smaller head and eyes, larger yolk, reduced swim bladder. That's a developmental delay / growth-impairment profile.
2. Point at the **chemical grouping**: > "Chemicals cluster by similarity of profile. That's how you can generate read-across hypotheses: which chemicals behave like cadmium?"
3. Switch organism to ***Drosophila*** to show that the same chemical gives a behavioural profile in the fly.

> "So, back to our question: cadmium perturbs development in fish, behaviour in flies and the oxidative stress response in human cells, at concentrations you can read off directly."

⚠️ **Don't** show the Daphnia z-score heatmap live (see the demo notes below).

---

## 12:00 – 13:00 · Wrap-up (slides 11–12)

> "To summarise: one chemical library, six organisms, more than a million phenotype records, and every number traceable to its experiment. If you want to go further, everything is available via **Downloads** and a documented **API**, so you can pull the data straight into R or Python.
>
> A few honest limitations: endpoints are organism-specific, so cross-species comparison happens at the profile level rather than endpoint-by-endpoint; coverage is still uneven across organisms; and data is still coming in from partners.
>
> Thank you. Happy to take questions."

---

## Q&A crib sheet

- **How are endpoints harmonised across labs?** Each partner's raw output is parsed into a common schema (experiment → condition → record → effect). Concentrations are kept as reported and also converted to µmol/L, and controls are flagged explicitly. Endpoints themselves stay organism-specific. We don't pretend a fish eye area equals a fly behaviour metric.
- **How is quality controlled?** Parsers validate each partner file; every condition links to its control; mixed concentration units are flagged in the app. *[Add any partner-level QC you want to mention.]*
- **What do the heatmap metrics mean?** Difference from control, z-score against control variability, and a dose-response evidence score, all computed per chemical × endpoint × exposure duration.
- **Can I get the raw data?** Yes, via Downloads and the API (OpenAPI docs in the top nav).
- **Why these 254 chemicals?** *[Add the consortium's selection rationale in one sentence.]*
- **Is there omics data too?** Yes, other sections of the Data Explorer cover transcriptomics and metabolomics (covered by other presenters).

---

## Demo prep notes (not for the audience)

- **Rehearse the exact click path the day before** and keep screenshots or a screen recording as backup. The app reaches the DB through an SSH tunnel.
- **Daphnia z-scores are inflated** in `mv_compare_heatmap_metrics` (values in the thousands to millions, e.g. tamoxifen ≈ 1.8 M, cadmium ≈ 357). This is probably a near-zero control SD. Avoid showing it, or fix it before the webinar.
- **The heatmap view only covers 4 organisms** (Daphnia, zebrafish, fly, human). *C. elegans* and *Xenopus* aren't in `mv_compare_heatmap_metrics` yet.
- **Concentrations are harmonised to µmol/L** in `phenotype_condition.exposure_concentration_umol_l`. It's populated for all 136,425 conditions in the live DB, so you can say so confidently.
- Zebrafish *Head Length (Dorsal View)* for cadmium has z ≈ −78. Check that it looks plausible before you show it; otherwise stick to Mean Eye Area.
- Backup chemical **5-Fluorouracil**: strong notochord curvature phenotype in zebrafish (z ≈ −9), a very visual teratogenic effect.
