#!/usr/bin/env bash
# Turn EMBER dandiset 000694 (RAVE Visualizer Demos) into a root-level BIDS derivative: flatten
# derivatives/rave-pipeline/ to the root, pin SourceDatasets to the upstream RAVE CSVs, match Name to
# the dandiset title, clear the sidecar warnings, and hoist shared sidecars to the root (inheritance).
# run.py beside it does the rewriting; each step is a no-op once applied.
#
# Needs only bash and Python 3. uv, Python and all they install go into a scratch directory,
# which is removed when this script ends, however it ends:
# - Python 3.13 with dandi-cli, to download and upload the draft, and bids-validator-deno,
#   which dandi-cli calls and which this script runs itself before anything is uploaded.
#
# Settings:
#   UPLOAD=0 (default) rebuilds and validates locally only, the safe way to try it;
#   UPLOAD=1 also uploads the result to the draft and deletes the paths it replaces.
#   DANDISET=000694, INSTANCE=ember-dandi, RAVE_COMMIT=af4c65be7b2b64c75997ffd9424a87d35fc70d76.
# Uploading needs an EMBER API key in EMBER_DANDI_API_KEY, or dandi-cli asks for it; it is not stored.
# README.md beside it gives the one block to paste.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dandiset="${DANDISET:-000694}"
instance="${INSTANCE:-ember-dandi}"
rave_commit="${RAVE_COMMIT:-af4c65be7b2b64c75997ffd9424a87d35fc70d76}"
upload="${UPLOAD:-0}"
sandbox="$(mktemp -d -t fix-000694-XXXXXX)"
cleanup() {
    # uv leaves parts of its cache read-only.
    chmod -R u+w "$sandbox" 2> /dev/null || true
    rm -rf "$sandbox"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

export UV_CACHE_DIR="$sandbox/uv-cache"
export UV_PYTHON_INSTALL_DIR="$sandbox/python"
export UV_NO_CONFIG=1
export PIP_CACHE_DIR="$sandbox/pip-cache"
export XDG_CACHE_HOME="$sandbox/cache"
export XDG_STATE_HOME="$sandbox/state"  # dandi-cli logs, on Linux; macOS keeps them in ~/Library/Logs/dandi-cli
export DANDI_NO_ET=1

echo "Installing uv, Python and dandi-cli into $sandbox"
if ! python3 -m venv "$sandbox/bootstrap" > /dev/null; then
    echo "This needs Python 3 with its venv module (on Debian and Ubuntu: apt install python3-venv)" >&2
    exit 1
fi
"$sandbox/bootstrap/bin/python" -m pip install --quiet --disable-pip-version-check "uv==0.14.0"
uv="$sandbox/bootstrap/bin/uv"
"$uv" venv --quiet --python 3.13 "$sandbox/env"
# dandi-cli 0.86 is the first tested here against the EMBER instance; the validator matches what it calls.
"$uv" pip install --quiet --python "$sandbox/env/bin/python" "dandi >= 0.86, < 0.87" "bids-validator-deno >= 3.1, < 4"
export PATH="$sandbox/env/bin:$PATH"

cd "$sandbox"

dandi download --output-dir . "dandi://$instance/$dandiset@draft" > /dev/null
cd "$dandiset"
find . -type f -not -name dandiset.yaml | sort > ../before.txt

python "$here/run.py" . "$rave_commit"

bids-validator-deno . --json > ../bids.json 2> /dev/null || true
# dandiset.yaml is DANDI's own metadata file, not part of the BIDS dataset: its NOT_INCLUDED error is expected.
python - ../bids.json << 'PYTHON'
import collections
import json
import sys

issues = [
    issue
    for issue in json.load(open(sys.argv[1]))["issues"]["issues"]
    if "/dandiset.yaml" not in (issue.get("location") or "")
]
print("BIDS validation:", dict(collections.Counter((i["severity"], i["code"]) for i in issues)) or "clean")
if any(issue["severity"] == "error" for issue in issues):
    sys.exit("BIDS validation failed; nothing was uploaded.")
PYTHON
find . -type f -not -name dandiset.yaml | sort > ../after.txt
echo "Files after the fix:"
sed 's/^/  /' ../after.txt

if [[ "$upload" != 1 ]]; then
    echo "Done: validated locally only. Run again with UPLOAD=1 to apply it to the draft."
    exit 0
fi

# overwrite, not skip: the rewritten sidecars and README must replace their earlier versions.
# --validation ignore only because dandi-cli also reports dandiset.yaml as non-BIDS; the check above already passed.
dandi upload --dandi-instance "$instance" --existing overwrite --validation ignore
mapfile -t replaced < <(comm -23 ../before.txt ../after.txt | sed "s#^\./#dandi://$instance/$dandiset/#")
if (( ${#replaced[@]} )); then
    dandi delete --force "${replaced[@]}"
fi
echo "Done. Review the draft at https://dandi.emberarchive.org/dandiset/$dandiset/draft before publishing a version."
