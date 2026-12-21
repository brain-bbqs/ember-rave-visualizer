# Make dandiset 000694 a root-level BIDS derivative

This is a one-off fix to the draft of the RAVE Visualizer Demos dandiset on the EMBER archive, so it runs from a terminal with an EMBER API key rather than from this app's tooling.
`run.sh` downloads the draft, rewrites it with `run.py`, checks it with the BIDS validator, and uploads the result, with everything it installs in a scratch directory that it removes when it ends.
Paste this into a bash terminal, with an EMBER API key at hand (dandi-cli asks for it, or reads `EMBER_DANDI_API_KEY`):

```bash
{
  scratch="$(mktemp -d)" &&
  git clone --quiet --filter=blob:none --branch claude/project-thread-6tw8vb https://github.com/brain-bbqs/ember-rave-visualizer "$scratch" &&
  UPLOAD=1 bash "$scratch/scripts/fix-000694/run.sh"
  rm -rf "$scratch"
}
```

Then review the draft at <https://dandi.emberarchive.org/dandiset/000694/draft> before publishing a version.

To try it first without changing anything on the archive, paste the same block with `UPLOAD=1` left out: it rebuilds and validates locally only.
