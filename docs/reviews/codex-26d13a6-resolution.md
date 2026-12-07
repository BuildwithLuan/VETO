# Review 26d13a6 resolution

Tests are in `test/review.test.ts` unless otherwise noted. “Already fixed in c18845f” refers to the current behavior, not to the quality of the original tests.

| Finding | Status | Test name |
| --- | --- | --- |
| 1. Veto window boundaries | Fixed in `3d14ba6`; simulation boundaries were already fixed in c18845f, but the bot could still press on the commit tick. | `review-1: accepts only presses in the announcement window`; `review-1: bots never issue a press on the commit tick` |
| 2. Streak and multiplier | Already fixed in c18845f. | `review-2: counts correct decisions and uses the prior streak for catch multipliers` |
| 3. Stall and recovery | Already fixed in c18845f. | `review-3: recovery continues play and a long stall skips exactly one move` |
| 4. Round-end input | Already fixed in c18845f. | `review-4: discards the pending move and inputs at the round end` |
| 5. Empty quantized window | Fixed in `510575b`; configurations without time to observe and veto are rejected. | `review-5: rejects windows too short to observe and veto before commit` |
| 6. Move distribution | Already fixed in c18845f. | `review-6: allocates exact phase quotas with decoys measured among good moves` |
| 7. Timing and rounding | Already fixed in c18845f. | `review-7: uses the first lead and exact ceiling for fractional commit times` |
| 8. Per-seed balance | Fixed in `be9528e`; the current adversarial variant was added in `34a2c57`. | `review-8: rejects per-seed losses hidden by means and checks the reported tuning`; `review-8: rejects a nearby real tuning that still passes the mean checks`; `test/balance.test.ts` |
| 9. Vacuous generator property | Fixed in `a6b6f07`. | `review-9: every generated bad move can be avoided by a veto`; `review-9: the generator property detects a bad hazard hidden from observations` |
| 10. Frame-rate test | Fixed in `ae9452c` by testing timestamped production app input against direct ticks at 60 and 144 Hz. | `review-10: production frame runner matches direct ticks at 60 and 144 Hz` |
| 11. Rank thresholds | Already fixed in c18845f. | `review-11: applies configurable rank thresholds inclusively to precision and recall` |

The exact finding 8 tuning now has careful ahead on all 200 seeds after reconciliation, although it still passes all original mean checks. The nearby variant changes the lead to 300 ms and false-alarm penalty to -2: it passes those same mean checks, but careful fails to beat masher on 9 of 200 seeds, so the 97% guard rejects it. The default configuration additionally requires a strict careful win on every seed.