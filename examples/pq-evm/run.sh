#!/usr/bin/env bash
set -euo pipefail
mode="${1:-local}"
[[ $# -le 1 && ("$mode" == local || "$mode" == entrypoint-forks) ]] || { echo "Expected local or entrypoint-forks" >&2; exit 2; }
kit="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/src" "$tmp/lib/mldsa" "$tmp/lib/openzeppelin/utils/introspection"
cp "$kit/examples/pq-evm/PqMigrationFixture.sol" "$tmp/src/"
if [[ "$mode" == entrypoint-forks ]]; then
  cp "$kit/examples/pq-entrypoint/PqEntryPointFixture.sol" "$tmp/src/"
fi
ml=https://raw.githubusercontent.com/skalenetwork/mldsa-solidity/088fee22dcacfc788fbf79bcc1b62daf4f26a5cf/src
oz=https://raw.githubusercontent.com/OpenZeppelin/openzeppelin-contracts/acd4ff74de833399287ed6b31b4debf6b2b35527/contracts
curl --proto '=https' --max-time 30 --fail --silent --show-error --location "$ml/MLDSA.sol" -o "$tmp/lib/mldsa/MLDSA.sol"
curl --proto '=https' --max-time 30 --fail --silent --show-error --location "$ml/IMLDSAVerifier.sol" -o "$tmp/lib/mldsa/IMLDSAVerifier.sol"
curl --proto '=https' --max-time 30 --fail --silent --show-error --location "$oz/utils/introspection/IERC165.sol" -o "$tmp/lib/openzeppelin/utils/introspection/IERC165.sol"
(
  cd "$tmp"
  shasum -a 256 -c >&2 <<'SUMS'
7aa95db2f05088da253aea7e255e673129cb0a675542032135fc81edfd0fdc31  lib/mldsa/MLDSA.sol
3287a2be876246ddb69fea3eb4e6be1464d59cfa345c948daa23393c7eda251c  lib/mldsa/IMLDSAVerifier.sol
7c5c3f98ab876991e7dd34b84d41137e836306eb9f36f6386a631f5be3f5d6d4  lib/openzeppelin/utils/introspection/IERC165.sol
SUMS
)
cat > "$tmp/foundry.toml" <<'TOML'
[profile.default]
solc_version = "0.8.30"
evm_version = "cancun"
optimizer = true
optimizer_runs = 200
via_ir = true
remappings = ["mldsa/=lib/mldsa/", "@openzeppelin/contracts/=lib/openzeppelin/"]
TOML
(cd "$tmp"; forge build --offline) >&2
cd "$kit"
npm run build --silent
if [[ "$mode" == entrypoint-forks ]]; then
  node examples/pq-entrypoint/run.mjs "$tmp/out"
else
  node examples/pq-evm/run.mjs "$tmp/out"
fi
