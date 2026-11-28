# png-squeeze-01-run-20261127

[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/egisiqotuje08/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/egisiqotuje08/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

Lossless PNG optimizer for the [make.fun bounty](https://make.fun/bounty/png-squeeze-01-run-20261127): one program (`main.ts`, Node 22, standard library only) squeezes each 1280x720 RGBA screenshot of a set of 8 into the smallest possible PNG, byte-exact on every pixel including fully transparent ones.

## How it works

- **Colour-type reduction** — flat images (≤256 colours) become paletted PNGs (type 3 + `tRNS` when alpha is present), grey images become greyscale (type 0, or type 4 with alpha), and RGBA images keep a `tRNS` key when every transparent pixel shares one colour.
- **Per-row adaptive filters** — each scanline tries Sub/Up/Avg/Paeth/None and keeps the best by entropy, minimum-sum, pair-count, or a brute-force zlib-at-level-4 cost with the previous 32 KiB as dictionary.
- **Custom DEFLATE encoder** — hash-chain LZ77 with lazy match candidates plus optimal parsing (shortest-path dynamic programming with an iterative Huffman cost model) and dynamic Huffman blocks, tuned to fit the 60-second wall budget for the whole set.
- **Deterministic** — the work budget is bounded by amount of work, never by the clock; two runs produce byte-identical output.

## Practice-set result (kit scorer)

Score **735,043** / 1,000,000 (house baseline fixed-paeth 1.0.0: 420,399), all 8 instances answered and exact:

| instance | theme | bytes | points (x1,000) |
|----------|-------|-------|-----------------|
| i001 | flat | 11,943 | 745,583 |
| i002 | rich | 49,472 | 734,354 |
| i003 | alpha | 97,717 | 729,538 |
| i004 | grey | 98,511 | 739,109 |
| i005 | flat | 16,232 | 753,678 |
| i006 | rich | 168,585 | 726,786 |
| i007 | alpha | 58,844 | 723,089 |
| i008 | grey | 24,332 | 728,209 |

One run takes ~31–42 s for the whole set (limit 60 s). Two runs produce byte-identical output for all 8 instances.

## Run

```sh
MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts
```

Reads `/input/<id>/image.png` (or `$MAKEFUN_INPUT_DIR`) and writes `/output/<id>/image.png` for `i001`–`i008`. No network, no dependencies, no environment secrets.

## License

MIT — see [LICENSE](LICENSE).
