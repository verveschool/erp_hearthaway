#!/bin/sh
set -eu
node_modules/.bin/tsc --skipLibCheck --target es2022 --module commonjs --moduleResolution node --resolveJsonModule --esModuleInterop --strict --outDir .regional-test lib/pay/regions.ts lib/pay/checkout.ts lib/pay/webhook.ts
node tests/regional.test.cjs
