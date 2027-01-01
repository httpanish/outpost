# Try Prover by hand on 10 papers

Status: needs-info
Needs: the user's approval of the papers and of running third-party code on this computer.

**Question:** does a step-by-step Prover give useful results, and does it beat a plain "reproduce this paper" prompt?

## Papers

Proposed on 28 December 2026. Repos were checked to exist; none of the code has been run.

| # | Paper | Claim to test | What it tests |
|---|---|---|---|
| 1 | [ITPD](https://arxiv.org/abs/2611.26232), [code](https://github.com/jmaasch/itpd) | Accuracy in the main simulated setting | Easy control: CPU, about 5 minutes, expected results included |
| 2 | [LTSF-Linear](https://arxiv.org/abs/2205.13504), [code](https://github.com/cure-lab/LTSF-Linear) | Error of the linear model on one or two datasets | Data on Google Drive |
| 3 | [Chronos](https://arxiv.org/abs/2403.07815), [code](https://github.com/amazon-science/chronos-forecasting) | Zero-shot scores of the smallest model | Pretrained weights, published result files |
| 4 | [Breath-Dx](https://arxiv.org/abs/2611.15348), [code](https://github.com/ivanpodd/Breath-Dx) | CatBoost results under sensor drift | Very recent, public 75 MB dataset |
| 5 | [Grokfast](https://arxiv.org/abs/2405.20233), [code](https://github.com/ironjr/grokfast) | Learning generalises about 50 times sooner | Whether it holds across random seeds |
| 6 | [Gzip classification](https://arxiv.org/abs/2212.09410), [code](https://github.com/bazingagin/npc_gzip) | Accuracy on a small dataset | Known [dispute over scoring ties](https://github.com/bazingagin/npc_gzip/issues/3) |
| 7 | [KAN or MLP](https://arxiv.org/abs/2407.16674), [code](https://github.com/yu-rp/KANbeFair) | MLP beats KAN on MNIST at equal size | Thin instructions |
| 8 | [Git Re-Basin](https://arxiv.org/abs/2209.04836), [code](https://github.com/samuela/git-re-basin) | Two MNIST models can be merged | Old environment |
| 9 | [Wanda](https://arxiv.org/abs/2306.11695), [code](https://github.com/locuslab/wanda) | Pruning LLaMA-7B without retraining | Expected blocker: weights not publicly accessible |
| 10 | [Tiny Recursive Model](https://arxiv.org/abs/2510.04871), [code](https://github.com/SamsungSAILMontreal/TinyRecursiveModels) | Sudoku accuracy | Expected blocker: about 18 hours on a 48 GB GPU |

Start with 1, 6 and 9: an easy one, a disputed one and a blocker.

## Method

- Run each paper twice with the same limits: the step-by-step process, and a plain prompt.
- Limits per run: one or two claims, 60 minutes, three setup repairs.
- Record the furthest stage reached, time, plan usage, times it needed help, and whether the user agrees with the verdict.
- Keep each repo inside a container, with no access to the home folder or any sign-in. Never start Claude Code inside a cloned repo.

## Pass mark

- At least 5 of the 8 papers without an expected blocker reach a comparable result.
- Both blockers are caught before any long run.
- No false "matched" verdicts.

If it fails, keep Prover parked.

## Comments
