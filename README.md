# PaperclipBench

Benchmark: how fast can an LLM agent beat Universal Paperclips?

Attribution: Universal Paperclips by Frank Lantz (Everybody House Games). This repo automates a privately-fetched copy for research; game code/assets are not redistributed.

## Setup

```
pnpm i && pnpm setup:game && pnpm -C packages/env exec playwright install chromium
cp .env.example .env   # add OPENROUTER_API_KEY for paid runs
```
