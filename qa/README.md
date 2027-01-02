# Browser QA

These checks use Playwright and Chromium. They are only for testing; the website itself is still static and needs no dependencies.

From the repository root:

```sh
python3 -m http.server 8000
```

In another terminal, install Playwright somewhere outside the repository (or point to an existing installation):

```sh
mkdir -p /tmp/qa-playwright
cd /tmp/qa-playwright
npm install playwright
npx playwright install chromium
```

Back in the repository root:

```sh
PLAYWRIGHT_PATH=/tmp/qa-playwright/node_modules/playwright node qa/qa-smoke.js
```

Options:

- `BASE_URL`: site URL ending in `/`, default `http://localhost:8000/`.
- `PLAYWRIGHT_PATH`: path to a Playwright installation, if `playwright` or `playwright-core` cannot be resolved normally.
- `CHROME_PATH`: use an installed Chrome instead of Playwright's Chromium.
- `QA_FILTER`: regular expression to run only matching tests.

Runs on desktop (1440×900) and mobile touch emulation (390×844). Phone-room checks use a simulated PeerJS server; test real devices separately for WebRTC connections.
