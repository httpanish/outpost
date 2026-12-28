# Outpost v1: technical feasibility

Research date: 28 December 2026. Terms, pricing and repository status were read on that date unless noted.
Text marked **Inference** is my reasoning, not a sourced fact. Text marked **Unverified** could not be confirmed.

## Verdict

**Version one is feasible as a local-first app, if Prover's promise is narrowed and the agent login is redesigned.**

| Step | Verdict | Main condition |
|---|---|---|
| Find | Feasible | Combine sources. None covers search, code links and retractions reliably. |
| Read | Feasible | Use arXiv HTML first. Do not host paper copies. |
| Claim-to-code links | Feasible as suggestions | Present as "likely locations", never as verified facts. |
| Check | Feasible as a blocker report | No evidence supports a calibrated "will run" score. |
| Prove | Risky | Expect usable evidence from a minority of papers. |
| Agent runtime | Needs a decision | API keys are the only route clearly allowed for both vendors. |
| Tinker | Feasible | Open in a separate tab. Old Python environments are the main problem. |

**What is risky**

- In the closest published system, only 8 of 28 papers with code yielded usable execution evidence ([FactReview, Table 12](https://arxiv.org/html/2604.04074)).
- Running an agent on a cloned repo can execute that repo's code on the host before any sandbox is involved (section 6).

**What would change the plan**

1. OpenAI bars Codex app-server login for commercial services. Anthropic bars Claude login inside third-party apps, but allows users to sign in to an unmodified Claude Code binary.
2. If Outpost becomes a hosted service, arXiv's terms block storing and serving most papers.
3. If most target papers need a GPU, local Docker is not enough, and E2B is ruled out because it has no GPUs.

---

## 1. Find

**Recommendation:** use OpenAlex for search and retraction status, arXiv for metadata, Crossref/Retraction Watch as a second retraction check, and Hugging Face for models and datasets. Extract code links from the paper itself. Make Semantic Scholar optional.

### Limits, price and reuse

| Source | Limits and price | Commercial use and storage |
|---|---|---|
| OpenAlex | [No key: $0.10/day per network, 10 requests/s. Free key: $1/day, 30 requests/s](https://help.openalex.org/api/authentication/). [Search costs $1 per 1,000 calls; single lookups are free](https://help.openalex.org/access/example-costs/). | [CC0. Storage, display, products and redistribution allowed](https://help.openalex.org/access/pricing/). |
| Semantic Scholar | [Keyless users share 1,000 requests/s; a new key gets 1 request/s](https://www.semanticscholar.org/product/api). | [Licence is to "access and display" data. Attribution required. Data may be CC BY-NC or ODC-BY. No repackaging or sublicensing the API](https://www.semanticscholar.org/product/api/license). |
| arXiv API | [One request every 3 seconds, one connection, across all machines you control](https://info.arxiv.org/help/api/tou.html). Free. | [Metadata is CC0. Papers are not](https://info.arxiv.org/help/api/tou.html). |
| Crossref | [Public: 5 DOI lookups/s, 1 query/s. Polite: 10 and 3. Plus: 150](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/). | [Almost all metadata is reusable without restriction; abstracts may be copyrighted](https://www.crossref.org/documentation/retrieve-metadata/rest-api/). |
| Hugging Face | [Per 5 minutes: 500 API calls anonymous, 1,000 with a free account](https://huggingface.co/docs/hub/rate-limits). | I found no API-specific commercial or storage clause in the [terms](https://huggingface.co/terms-of-service). **Unverified** whether bulk storage is allowed. |

OpenAlex key rules matter for a local app. An app gets one free key, and rotating free accounts is not allowed. Users [may bring their own key](https://help.openalex.org/api/authentication/) for their own requests.

### Retraction status

- OpenAlex exposes `is_retracted` and the broader `is_pulled`. It merges Retraction Watch, Crossref, PubMed and [arXiv withdrawals](https://help.openalex.org/data/works/pulled/), and rebuilds nightly.
- Crossref returns retractions in [`update-to` and `updated-by`, with a `source` of publisher or retraction-watch](https://www.crossref.org/documentation/retrieve-metadata/retraction-watch/). The full CSV is updated each working day.
- **Crossref alone misses arXiv papers.** arXiv DOIs are registered with DataCite. My test lookup of `10.48550/arXiv.1706.03762` returned 404 from Crossref and succeeded at [DataCite](https://api.datacite.org/dois/10.48550/arXiv.1706.03762).
- Semantic Scholar's [API specification](https://api.semanticscholar.org/graph/v1/swagger.json) contains no retraction field.
- Badge wording should separate "retracted", "withdrawn by authors" and "no notice found". The last is not proof of good standing.

### Code links

Hugging Face's paper API returns `githubRepo` and whether it was [added automatically](https://huggingface.co/api/papers/2309.06180). Coverage is thin. I sampled 100 cs.LG papers submitted on 11 May 2026:

| Signal | Papers out of 100 |
|---|---|
| Had a Hugging Face paper record | 19 |
| Had a `githubRepo` there | 4 |
| Had a GitHub, GitLab or Hugging Face link in arXiv metadata | 10 |
| Either | 13 |

This is one day and one category, so treat it as a rough signal. It did not check links in the full text. **Inference:** full-text extraction must be the main method, with user confirmation of the official repo.

### arXiv papers in a commercial product

- You must not ["store and serve arXiv e-prints (PDFs, source files, or other content) from your servers"](https://info.arxiv.org/help/api/tou.html) without the copyright holder's permission or a suitable licence.
- Most papers use arXiv's default licence, which [does not let arXiv grant others distribution rights](https://info.arxiv.org/help/bulk_data.html). Tools built on full text must link back to arXiv for downloads.
- Retrieval and storage for ["your own personal use, or for research purposes"](https://info.arxiv.org/help/api/tou.html) is allowed.
- CC BY and CC BY-SA papers [allow commercial reuse](https://info.arxiv.org/help/license/index.html). NC variants do not.
- The licence is [in the OAI-PMH feed, not the search API](https://info.arxiv.org/help/license/reuse.html).

**Inference:** each user's app fetching papers to that user's disk fits these terms far better than a shared server cache. The terms do not address a paid local app directly, so ask arXiv.

---

## 2. Read

**Recommendation:** use arXiv HTML first, then a parsed PDF. Use LaTeX source only as a repair path. Always show the original PDF as the reference copy.

| Source | Strength | Weakness |
|---|---|---|
| arXiv HTML | Stable-looking element IDs (`S1.p1.1`) and embedded TeX for equations. I confirmed both in the [Dude paper](https://arxiv.org/html/2609.03416). | [About 97% of submissions produce some HTML, but only about 75% convert without errors](https://arxiv.org/pdf/2605.16562). |
| LaTeX source | Exact equations and labels. | About [10% of papers are PDF-only](https://arxiv.org/pdf/2605.16562). Custom macros need expansion. arXiv's [robots.txt](https://arxiv.org/robots.txt) disallows `/e-print` and `/src`. |
| Parsed PDF | Works for any paper and gives page positions. | Equations are reconstructed, so errors are possible. |

`/html` and `/pdf` are allowed by robots.txt, with a 15-second crawl delay. Bulk source is on [Amazon S3, paid by the requester](https://info.arxiv.org/help/bulk_data_s3.html).

**Inference:** anchor notes to paper version, element ID and a text quote together. IDs could change if arXiv reconverts a paper.

### Parser licences and hardware

| Tool | Code licence | Model weights | Hardware |
|---|---|---|---|
| Marker | [Apache 2.0](https://github.com/datalab-to/marker/blob/master/LICENSE) | [Modified OpenRAIL-M](https://github.com/datalab-to/marker/blob/master/MODEL_LICENSE). Beyond personal or research use, barred above $5M revenue or $5M funding. Also barred if you compete with the licensor. | [`fast` mode is CPU-only; `balanced` uses a GPU](https://github.com/datalab-to/marker). |
| MinerU | [Custom licence based on Apache 2.0](https://github.com/opendatalab/MinerU/blob/master/LICENSE.md). Separate licence above 100M monthly users or $20M monthly revenue. Online services must credit it. | Varies: [4.5 models](https://huggingface.co/opendatalab/MinerU-4.5_models_onnx) are Apache 2.0, but [MinerU2.5-2509](https://huggingface.co/opendatalab/MinerU2.5-2509-1.2B) is AGPL-3.0. | [Basic runs on CPU; 16 GB RAM advised for higher throughput](https://opendatalab.github.io/MinerU/usage/tiers/). |
| Docling | [MIT](https://github.com/docling-project/docling/blob/main/LICENSE) | [Layout model](https://huggingface.co/docling-project/docling-layout-heron) and [Granite-Docling](https://huggingface.co/ibm-granite/granite-docling-258M): Apache 2.0. [docling-models](https://huggingface.co/docling-project/docling-models): CDLA-Permissive 2.0 and Apache 2.0. | CPU works. The 2024 report measured about [2.4 to 6.2 GB peak memory](https://arxiv.org/pdf/2408.09869). |
| GROBID | [Apache 2.0](https://github.com/grobidOrg/grobid/blob/master/LICENSE) | I found no separate weight licence. **Unverified** for every deep-learning model. | [4 GB RAM for full text; 4 GB GPU memory for the deep-learning image](https://grobid.readthedocs.io/en/latest/Grobid-docker/). No Windows guarantee. |

**Pick Docling as the default fallback.** Its licences are the simplest. Marker publishes better scores than Docling ([78.6 vs 67.5](https://github.com/datalab-to/marker)), but that is the vendor's own benchmark and its weight licence restricts growth. Add GROBID only if references need better parsing.

---

## 3. Claim-to-code links

**Recommendation:** ship it as an assisted navigation feature. Do not make "we verified the code matches the paper" the signature promise.

### How existing systems work

- **Dude** extracts claims, maps each to code with grep, glob and read, then checks both directions (paper to code and code to paper). Agents negotiate disputed cases ([paper](https://arxiv.org/html/2609.03416)). Its [mapper prompt](https://github.com/VinnyLiu0817/Dude/blob/main/agents/Claude/code_mapper.md) returns file, line range, symbol and a status of mapped, partial, ambiguous or not found. That is a good schema to learn from.
- **FactReview** assigns Supported, Flawed, Questioned or Unverified. An LLM judges evidence, then fixed rules set the status. Letting the LLM set the status raised false support [from 6.8% to 12.4%](https://arxiv.org/html/2604.04074).

### Accuracy

| Evidence | Result | What it does not show |
|---|---|---|
| [SciCoQA](https://arxiv.org/pdf/2601.12910): 92 real and 543 synthetic mismatches | Best single models find 46.7% of real mismatches | Location accuracy |
| [Dude](https://arxiv.org/html/2609.03416) on SciCoQA | GPT-5.4: 80.4% recall, 93.7% precision. GPT-5.5: 82.6% and 96.2% | Precision on unannotated findings; these were excluded from the count |
| Dude on 20 recent papers | 93.8% precision, 81.8% recall | True recall; the reference set was pooled from the tested systems |
| [FactReview](https://arxiv.org/html/2604.04074), 300 papers | 79.2% status accuracy, 6.8% false support | Code-link accuracy; most of the papers were not in the 28-paper code subset |
| [BioCon](https://arxiv.org/html/2603.22018), sentence to function in the same project | Best top-1 hit rate 46.2%; best top-10 73.9% | Agent performance; these are embedding models on bioinformatics code |

Two cautions apply:

- Dude and SciCoQA measure **mismatch detection**, not whether a link points to the right lines. BioCon is the nearest direct measure I found. I found no equation-to-code dataset for ML.
- FactReview's reference claims began as output from its own pipeline, then were corrected by annotators. That could favour it (**Inference**). Independent annotators agreed on status 82.6% of the time.

### Licences

- Dude's repo has [no licence](https://api.github.com/repos/VinnyLiu0817/Dude). **Inference:** treat it as not reusable; reimplement the ideas.
- FactReview is [AGPL-3.0](https://github.com/DEFENSE-SEU/FactReview). Avoid copying its code into a closed product.
- SciCoQA code is [Apache 2.0](https://github.com/UKPLab/scicoqa) and its data is [CC BY 4.0](https://huggingface.co/datasets/UKPLab/scicoqa), so it can serve as a regression test.

### What the interface must show

- "Likely location" with file, lines and commit, plus alternatives when ambiguous.
- Separate labels for "not found", "not checked" and "conflicts". Not found is not proof of absence.
- The paper quote beside the code, so a user can judge quickly.
- Whether the code is the main path or an example. Dude's reported false positives include [demo notebooks](https://arxiv.org/html/2609.03416).
- Confirm and reject buttons, with user-confirmed links styled differently.
- No percentage confidence until it has been calibrated on Outpost's own data.

---

## 4. Check

**Recommendation:** show a list of blockers and unknowns, with evidence for each. Do not show a single "will run" score in v1.

### What studies show

- **Declared dependencies help but are not enough.** Of 15,817 biomedical notebooks with declared dependencies, 10,388 installed and [1,203 ran without errors](https://arxiv.org/pdf/2308.07333).
- **Installation itself often fails.** In a GitHub study, dependencies failed to install for [75,059 of 118,483 notebooks](https://leomurta.github.io/papers/pimentel2019a.pdf). `requirements.txt` failed less often than `setup.py` or Pipfile, but still about 61% of the time.
- **Containers help with setup only.** Rebuilding containers fixed dependency installation in [64 of 96 repos](https://arxiv.org/pdf/2604.01072), yet 53.7% of notebooks still had low output fidelity.
- **Missing resources matter most in the closest ML sample.** Among FactReview's 28 repos, [missing resources affected 11, environment failures 9 and runtime failures 7](https://arxiv.org/html/2604.04074).
- **Running is not the same as correct.** Across 7,553 issues from 1,149 ML papers, "silent wrong setup" was [52 to 59% of issues](https://arxiv.org/pdf/2606.18237).
- **Reading alone finds many blockers.** Without running code, Codex with GPT-5.5 surfaced a related human-reported blocker for 89.7% of those papers. Exact matches covered only [25.4% of issues](https://arxiv.org/pdf/2606.18237). Average cost was about $1.26 to $1.53 per paper in the two splits I read.

I found no study that isolates pinning, weights, GPU need or repo age as predictors for ML paper repos. **Unverified:** the weight each signal deserves. The notebook studies cover other fields, so treat them as proxies.

### Signals and where to get them

| Signal | Source | Treat as |
|---|---|---|
| Lockfile, pinned versions, Dockerfile, Python version | GitHub file tree and contents | Strong setup evidence (**Inference**) |
| Checkpoint exists, is gated, and its size | Hugging Face model API: [`gated`, `usedStorage`, `safetensors`](https://huggingface.co/api/models/meta-llama/Llama-3.1-8B?expand[]=gated&expand[]=usedStorage&expand[]=safetensors) | Hard blocker if gated or missing |
| Dataset access and size | Hugging Face dataset API. ImageNet-1k reports [`gated: auto` and about 645 GB](https://huggingface.co/api/datasets/ILSVRC/imagenet-1k?expand[]=usedStorage&expand[]=gated) | Hard blocker if inaccessible or too large |
| Dead links to data or weights | HTTP check of README links | Hard blocker |
| GPU need | README, configs and code; parameter count from the Hub | Estimate only |
| Age and activity | GitHub `pushed_at`, `archived` | Weak hint |
| Known failures | GitHub issues | Useful evidence |

GitHub allows [60 requests/hour without login and 5,000 with one](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). Users will need to connect GitHub.

---

## 5. Prove

**Recommendation:** support small evaluation and analysis runs first, not full training. Use local Docker with strict settings for CPU and local GPU work, and Modal as an opt-in GPU route. Ask the user to approve the plan and maximum cost before each run.

### Sandbox options

| Option | Isolation | GPU | Network control | Status and price |
|---|---|---|---|---|
| Local Docker | [Shares the host kernel](https://docs.docker.com/sandboxes/security/isolation/) | Yes, with the NVIDIA toolkit, which had a [critical flaw in 2024](https://github.com/NVIDIA/nvidia-container-toolkit/security/advisories) | Off, bridge or custom | Free engine; user's hardware |
| gVisor | User-space kernel between code and host | [Yes, on supported drivers. Much less effective against flaws in the NVIDIA driver](https://gvisor.dev/docs/user_guide/gpu/) | Through the container runtime | [Active, Apache 2.0](https://github.com/google/gvisor) |
| Docker Sandboxes | [MicroVM with its own kernel](https://docs.docker.com/sandboxes/security/isolation/) | **Unverified**: not mentioned on the pages I read | Policy controls | [Local use is free for commercial work](https://docs.docker.com/sandboxes/faq/) |
| Firecracker | MicroVM | [Passthrough is a developer preview](https://github.com/firecracker-microvm/firecracker/blob/main/docs/device-passthrough.md) | You build it | Active, Apache 2.0 |
| E2B | Hosted sandbox | [None, including in your own cloud](https://docs.e2b.dev/faq/gpu-support) | [On/off plus allow and deny lists](https://docs.e2b.dev/network/internet-access) | [Free tier with $100 credit; Pro $150/month plus usage](https://e2b.dev/pricing) |
| Modal | [gVisor, or a microVM for CPU work](https://modal.com/docs/guide/sandbox-security-and-isolation) | [Yes, gVisor only, and runs can be preempted](https://modal.com/docs/guide/sandbox-resources) | [Block all, or allow by domain](https://modal.com/docs/guide/sandbox-networking) | [Usage-based; $30/month included compute](https://modal.com/pricing) |

At Modal's [listed per-second rates](https://modal.com/pricing), a T4 is about $0.54/hour, an A100 80 GB about $2.69/hour and an H100 about $4.29/hour, before CPU and memory. Sandboxes run for [up to 24 hours](https://modal.com/docs/guide/sandbox-lifecycle).

**Daytona:** the archive is real. Its README says core development [moved to a private codebase in June 2026](https://github.com/daytonaio/daytona) and the repo will get no more updates or fixes. The old [AGPL-3.0 release](https://github.com/daytonaio/daytona/blob/v0.190.0/LICENSE) can still be forked without support. The [hosted service](https://www.daytona.io/pricing) continues. Do not build on the old self-hosted code.

### Minimum run policy

**Inference**, informed by [FactReview's sandbox defaults](https://github.com/DEFENSE-SEU/FactReview/blob/main/src/fact_generation/execution/config.py) (no network, all capabilities dropped, no new privileges, read-only root, non-root user, resource limits):

1. Fetch and build with an allowlist of package, GitHub and Hugging Face hosts.
2. Run the experiment with the network off.
3. Never mount the home directory, Docker socket, SSH keys or agent login.
4. Record the commit, image digest, commands, file changes, hardware and logs.
5. Allow repairs to setup only. FactReview caps repairs at [three rounds and forbids changing the experiment](https://arxiv.org/html/2604.04074).

### What the benchmarks really show

**CORE-Bench**

- It has 90 papers, 45 in the public test set. Capsules came from CodeOcean, were already known to reproduce, and [ran in under 45 minutes](https://arxiv.org/pdf/2409.11363).
- Claude Code with Opus 4.5 scored [77.78% automatically and 95.5% after manual validation](https://hal.cs.princeton.edu/corebench_hard). HAL calls the benchmark solved.
- The correction covered [nine tasks: eight regraded as correct and one removed](https://substack.com/@sayash/note/c-183913356) because its data link was dead. Causes included overly strict numeric ranges and ambiguous questions.
- Those counts do not quite reproduce 95.5%: 35 passes plus eight regrades, out of 44, is 97.7%. I could not resolve the difference (**Unverified**).
- The same author warns that real reproduction [may be harder](https://substack.com/@sayash/note/c-183913356), since the benchmark asks for selected results from quick repos.

**Cost**

- HAL lists $87.16 for that run. Divided by 45 tasks, that is about **$1.94 per task** (my arithmetic).
- HAL also states that some costs are [overstated by exactly 2x and not yet corrected](https://hal.cs.princeton.edu/corebench_hard). If this row is affected, the figure is about $0.97. **Unverified** which applies. Costs also ignore caching discounts and cover API use only.
- FactReview averaged [$14.40 per paper with a completed experiment](https://arxiv.org/html/2604.04074): $4.10 for models and $10.30 for compute.

**FactReview's funnel is the better planning guide**

| Stage | Papers |
|---|---|
| Had a code repo | 28 |
| Resources available and environment ready | 19 |
| At least one experiment finished | 14 |
| Target metric recovered | 11 |
| Result matched the claim's conditions | 8 |

That is 29%, using an A100 80 GB and a 60-minute limit per paper. The sample is small.

**Inference for labels:** use "contradicted" only when the dataset, split, metric, model and settings match the claim, and the gap exceeds expected variation. Otherwise use "untestable" or "ran, not comparable". The four planned labels need that extra state, or a visible reason under "untestable".

---

## 6. Agent runtime

**Recommendation:** put the agent behind an adapter and support API keys first. Add "use your installed Claude Code" only as an unmodified external program, after Anthropic confirms the design in writing. Do not depend on Codex subscription login unless Outpost qualifies for OpenAI's programme.

This is a reading of published terms, not legal advice.

### Anthropic

**Not allowed**

> "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users."
> ([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance))

The [Agent SDK docs](https://code.claude.com/docs/en/agent-sdk/overview) say the same for products built on the SDK, "unless previously approved", and direct developers to API keys.

**Allowed, with conditions**

The [same legal page](https://code.claude.com/docs/en/legal-and-compliance) permits products to preinstall or run Claude Code if they accept the Commercial Terms, leave the binary unmodified, keep every login method, and do not pay for or resell usage. Each user must use their own credentials, which may be a subscription. The login ban does not:

> "prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription"

**Ambiguity**

- It is unclear whether Outpost starting many unattended `claude -p` jobs counts as a user running Claude Code, or as routing requests through plan credentials.
- Advertised plan limits ["assume ordinary, individual usage"](https://code.claude.com/docs/en/legal-and-compliance).
- The consumer terms restrict [automated access](https://www.anthropic.com/legal/consumer-terms) except with an API key or where explicitly permitted.
- Billing has shifted. A June 2026 change was paused. As of the 7 October 2026 update, `claude -p` on a plan login [still draws from subscription limits](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan).

### OpenAI

> "App-server authentication has never been permitted for commercial or hosted services."
> ([Codex app-server docs](https://learn.chatgpt.com/docs/app-server))

- Existing local or open-source apps may keep using app-server login, but OpenAI recommends moving to Sign in with ChatGPT.
- Sign in with ChatGPT can share plan usage. The self-serve docs cover ["open-source and locally hosted apps"](https://developers.openai.com/siwc/token-sharing-open-source). Paid or remotely hosted apps must complete an interest form.
- Commercial access is currently for ["a select group of commercial partners"](https://developers.openai.com/siwc/request-client-id).
- For programmatic Codex CLI work, OpenAI's docs [point to API keys](https://learn.chatgpt.com/docs/auth).

**Ambiguity:** a paid app that runs locally fits both "locally hosted" and "paid". The docs I read also do not say whether launching the user's own `codex exec` counts as app-server authentication.

### What this means for the design

| Outpost model | Claude | Codex |
|---|---|---|
| Free, open source, local | User's own Claude Code login looks workable; confirm | Sign in with ChatGPT is documented |
| Paid, local | Same, with more need for confirmation | Partner approval or API key |
| Hosted | API key, or unmodified Claude Code under the conditions above | Partner approval or API key |

### Security issue to design around

Without `--bare`, `claude -p` [runs hooks from the project's `.claude/settings.json` and connects its `.mcp.json` servers, even in a folder never trusted](https://code.claude.com/docs/en/headless). A malicious paper repo could therefore run code on the host.

**Inference:** never start a host agent inside a cloned repo. Keep the clone inside the sandbox and give the agent narrow tools to read files and run commands there. This also keeps the login away from untrusted code.

---

## 7. Tinker

**Recommendation:** start marimo inside a copy of the finished run's container and open it in a new tab. Store run metrics in Outpost's own SQLite tables, with Trackio as an optional import.

### marimo

- It is [Apache 2.0 and active](https://github.com/marimo-team/marimo), runs [in Docker](https://docs.marimo.io/guides/deploying/deploying_docker/), and [converts Jupyter notebooks](https://docs.marimo.io/cli/).
- It can be [mounted in a FastAPI app](https://docs.marimo.io/guides/deploying/programmatically/), but those kernels run in the same process. Do not use that for untrusted code.
- [Iframes work](https://docs.marimo.io/guides/publishing/embedding/). However, combining `allow-scripts` with `allow-same-origin` on the same origin lets content remove its own sandbox. Cross-site login cookies need [HTTPS and a special setting](https://docs.marimo.io/guides/deploying/authentication/).
- Current source requires [Python 3.11 or newer](https://github.com/marimo-team/marimo/blob/main/pyproject.toml). Older paper environments cannot install it directly.

**Inference:** for old environments, install marimo in a separate Python and call the paper's code as a subprocess. Bind to localhost, keep the access token on, and use a copy so the original evidence stays unchanged. I found no documented way to attach marimo to a remote or older kernel (**Unverified**).

### Trackio

- It is [MIT licensed](https://github.com/gradio-app/trackio), local-first, and stores runs in SQLite.
- It can be queried by [CLI and read-only SQL](https://huggingface.co/docs/trackio/storage_schema), Python and HTTP. Containers can log to a [self-hosted server](https://huggingface.co/docs/trackio/main/en/self_hosted_server).
- Its [iframe docs](https://huggingface.co/docs/trackio/deploy_embed) describe dashboards hosted on Hugging Face Spaces. A [custom frontend](https://github.com/gradio-app/trackio) over the same API is supported. Embedding a local dashboard is **Unverified**.
- It needs [Python 3.10 or newer](https://github.com/gradio-app/trackio/blob/main/pyproject.toml), and most paper code will not log to it. Prover must parse logs and result files anyway.

---

## Open unknowns and cheapest tests

| Unknown | Cheapest test |
|---|---|
| Does Anthropic allow Outpost to launch the user's Claude Code for unattended jobs? | Send sales a one-page flow diagram and ask for a written answer. |
| Can a paid local app use Sign in with ChatGPT? | Submit OpenAI's interest form with the same diagram. |
| Does arXiv accept a paid local app caching papers per user? | Ask arXiv support, quoting the "store and serve" clause. |
| What share of target papers have code, and can we find it? | Extract links from the full text of 100 papers and check them by hand. |
| How often does Prover produce usable evidence? | Try 10 papers the target users care about, by hand with an agent. Record the FactReview funnel stage each reaches. |
| How many of those need a GPU? | Record hardware needs in the same 10-paper trial. |
| Are claim-to-code links accurate enough? | Hand-label 50 claims from 10 repos. Measure top-1 and top-3 accuracy, and time saved. |
| Which preflight signals predict failure? | Log every signal before each trial run, then compare with outcomes. |
| Is arXiv HTML good enough for the reader? | Check 30 target papers for missing equations, broken tables and usable IDs. |
| Does strict local isolation work with GPUs? | Run one known CUDA sample under gVisor on the oldest supported driver. |
| Does marimo work beside an old environment? | Test one Python 3.8 container with marimo in a separate Python. |
| Is local Trackio embeddable? | Load a local dashboard in an iframe and check headers and cookies. |

**Do the 10-paper Prover trial and the two vendor questions first.** They decide the headline feature and the architecture. The rest can wait.

## Method and limits

- I read the full text of Dude and FactReview, and selected sections of the other papers. I inspected the Dude and FactReview repos through GitHub but ran no research code.
- Prices exclude tax and may change. The pages cited are live, so wording may differ later.
- Search results were used only to find sources. Every citation points to the page or file itself.
