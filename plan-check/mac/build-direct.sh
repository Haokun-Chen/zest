#!/usr/bin/env bash
# Build a local universal macOS helper using the tools described in the README.
set -euo pipefail
cd "$(dirname "$0")/../.."
tools=${1:?absolute path to the prepared tools}
out=${2:?new absolute ZIP path}
origin=${3:?exact private HTTPS origin}
[[ "$tools" = /* && "$out" = /* && ! -e "$out" ]] || exit 1
[[ "$origin" =~ ^https://[a-z0-9][a-z0-9-]{0,62}\.up\.railway\.app$ ]] || exit 1
tmp=$(mktemp -d "$tools/direct-XXXXXXXX")
app="$tmp/Zest Railway Test.app"
exe="$app/Contents/MacOS/Zest"
res="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$res" "$tmp/input/mac"
cp plan-check/mac/{direct-setup,direct-transport}.mjs "$tmp/input/mac/"
sed "s|__DEFAULT_ORIGIN__|$origin|" plan-check/mac/start-direct.mjs > "$tmp/input/mac/start-direct.mjs"
cp plan-check/{oauth,meal}.mjs "$tmp/input/"
sed '/^if (process.argv\[1\] /,$d' plan-check/zest.mjs >"$tmp/input/zest.mjs"
grep -q 'export {page,' "$tmp/input/zest.mjs"
for pair in arm64:aarch64 x64:x64; do
  "$tools/node_modules/@oven/bun-linux-x64/bin/bun" build --compile \
    --target="bun-darwin-${pair%:*}" \
    --compile-executable-path="$tools/node_modules/@oven/bun-darwin-${pair#*:}/bin/bun" \
    --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
    --outfile="$tmp/Zest-${pair%:*}" "$tmp/input/mac/start-direct.mjs"
done
sed -e 's/Zest Plan Check/Zest Railway Test/g' -e 's/local.zest.plancheck/local.zest.railwaytest/g' plan-check/mac/Info.plist > "$app/Contents/Info.plist"
cp "$tools/BUN-LICENSE.md" plan-check/LICENSE "$res/"
rc=("$tools/rcodesign" -C /dev/null)
"${rc[@]}" macho-universal-create -o "$exe" "$tmp/Zest-x64" "$tmp/Zest-arm64"
chmod 755 "$exe"
"${rc[@]}" sign --entitlements-xml-file plan-check/mac/Entitlements.plist "$app"
python3 plan-check/mac/verify.py "$app"
cd "$tmp"
zip -q -1 -r "$out" 'Zest Railway Test.app'
unzip -tq "$out"
